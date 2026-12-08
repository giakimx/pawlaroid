import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { filesystemOrderStorage, stageArtwork } from '../order-artwork.mjs';
import { orderArtworkPaths, purgeDeliveredArtwork, readOrderRecord, recordArtworkRetention } from '../order-retention.mjs';
import { orderNumber } from '../order-receipt.mjs';
import { product } from '../src/config.js';
import { frameFor } from '../src/image.js';

function pngHeaderFixture(width, height) {
  const png = Buffer.alloc(57);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12);
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  png.write('IDAT', 37);
  png.write('IEND', 49);
  return png;
}

test('artwork stays temporary through unpaid checkout, then expires 60 days after delivery unless held', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pawlaroid-retention-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const origin = 'http://localhost:4173';
  const signingSecret = 'test-signing-secret';
  Object.assign(process.env, {
    STRIPE_SECRET_KEY: 'sk_test_fixture',
    STRIPE_WEBHOOK_SECRET: signingSecret,
    STRIPE_AUTOMATIC_TAX: 'false',
    PAWLAROID_ORDER_DIR: directory,
    PAWLAROID_PUBLIC_URL: origin,
    VERCEL: '0',
  });
  const { checkoutRequest } = await import('../stripe-checkout.mjs');
  const storage = filesystemOrderStorage(directory);
  const attempt = randomUUID();
  const version = 'test-policy';
  const orientation = 'horizontal';
  const { width, height } = frameFor(orientation);
  const dpi = product.print.dpi;
  const item = {
    orientation, quantity: 2, size: 'L',
    original: await stageArtwork(storage, attempt, 'original', pngHeaderFixture(7, 9)),
    print: await stageArtwork(storage, attempt, 'print', pngHeaderFixture(Math.round(width * dpi), Math.round(height * dpi))),
    preview: await stageArtwork(storage, attempt, 'preview', pngHeaderFixture(800, 800)),
  };
  const secondPreview = pngHeaderFixture(800, 800);
  secondPreview[56] = 1;
  const otherItem = { ...item, quantity: 1,
    original: await stageArtwork(storage, attempt, 'original', pngHeaderFixture(9, 7)),
    preview: await stageArtwork(storage, attempt, 'preview', secondPreview),
  };
  const designs = [item, otherItem];
  const stripeSession = { id: 'cs_test_fixture', url: 'https://checkout.stripe.com/fixture', livemode: false,
    status: 'open', allow_promotion_codes: true, customer_details: { email: 'gig@example.com', phone: '+15555550123' },
    collected_information: { shipping_details: { name: 'Sample Customer' } },
    total_details: { amount_discount: 300, amount_shipping: 0, amount_tax: 0 }, automatic_tax: { enabled: false } };
  const stripeEndpoint = 'https://api.stripe.com/v1/checkout/sessions';
  const sessionEndpoint = stripeEndpoint + '/' + stripeSession.id;
  let completesDuringExpiry = false;
  t.mock.method(globalThis, 'fetch', async (url, { body, method }) => {
    if (url === sessionEndpoint) return Response.json(stripeSession);
    if (url === sessionEndpoint + '/expire' && method === 'POST') {
      stripeSession.status = completesDuringExpiry ? 'complete' : 'expired';
      return Response.json(stripeSession, { status: completesDuringExpiry ? 400 : 200 });
    }
    assert.equal(url, stripeEndpoint);
    assert.equal(body.get('allow_promotion_codes'), 'true');
    assert.equal(body.get('phone_number_collection[enabled]'), 'true');
    assert.ok(![...body.keys()].some(field => field.startsWith('custom_fields[')));
    assert.equal(body.get('shipping_address_collection[allowed_countries][]'), product.shipping.country);
    assert.match(body.get('success_url'), /&session_id=\{CHECKOUT_SESSION_ID\}$/);
    assert.match(body.get('line_items[0][price_data][product_data][description]'), /^Design 01 · White · Size L · horizontal$/);
    if (body.has('line_items[1][quantity]')) {
      assert.equal(body.get('line_items[0][quantity]'), '2');
      assert.equal(body.get('line_items[1][quantity]'), '1');
      assert.match(body.get('line_items[1][price_data][product_data][description]'), /^Design 02 · White · Size L · horizontal$/);
    }
    stripeSession.metadata = {
      pawlaroid_checkout_schema: body.get('metadata[pawlaroid_checkout_schema]'),
      pawlaroid_fulfillment_sheet: body.get('metadata[pawlaroid_fulfillment_sheet]'),
    };
    stripeSession.client_reference_id = body.get('client_reference_id');
    return Response.json(stripeSession);
  });

  async function call(action, { data, method, headers = {} }) {
    const request = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
    request.method = method;
    request.headers = { origin, 'content-type': 'application/json', ...headers };
    request.socket = { remoteAddress: '127.0.0.1' };
    const response = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(result) { this.result = headersAreJSON(this.headers) ? JSON.parse(result) : result; },
    };
    await checkoutRequest(request, response, new URL('/api/checkout/' + action, origin), version);
    return response;
  }
  function headersAreJSON(headers) {
    return headers['Content-Type'].startsWith('application/json');
  }
  async function post(action, data, headers) {
    const response = await call(action, { data, method: 'POST', headers });
    assert.equal(response.status, 200, JSON.stringify(response.result));
    return response.result;
  }

  const { id } = await post('session', { accepted: true, attempt, version, items: designs });
  assert.deepEqual(await orderArtworkPaths(storage, id), []);
  const session = {
    ...stripeSession, amount_subtotal: 3 * product.price, currency: product.currency.toLowerCase(),
    shipping_cost: { amount_subtotal: 0 }, amount_total: 3 * product.price - 300,
  };
  const eventTimestamp = Math.floor(Date.now() / 1000);
  function webhook(type, paymentStatus, fields = {}) {
    const now = Math.floor(Date.now() / 1000);
    const event = { type, created: eventTimestamp, data: { object: { ...session, ...fields, payment_status: paymentStatus } } };
    const signature = createHmac('sha256', signingSecret).update(now + '.' + JSON.stringify(event)).digest('hex');
    return post('webhook', event, { 'stripe-signature': 't=' + now + ',v1=' + signature });
  }
  await webhook('checkout.session.completed', 'unpaid');
  assert.deepEqual(await orderArtworkPaths(storage, id), []);
  await webhook('checkout.session.async_payment_succeeded', 'paid');
  await webhook('checkout.session.async_payment_succeeded', 'paid');
  assert.equal((await orderArtworkPaths(storage, id)).length, 7);
  assert.equal((await readOrderRecord(storage, id, 'artwork')).items[0].print.dpi, 300);
  assert.equal((await readOrderRecord(storage, id, 'payment')).total, session.amount_total);
  assert.equal(orderNumber('2026-12-08T21:19:00Z', 'gigioxxi@example.com'), '2612081619-gig');
  const authorization = { authorization: 'Bearer ' + session.id };
  const receiptRoute = 'receipt?order=' + id;
  assert.equal((await call(receiptRoute, { method: 'GET' })).status, 404);
  assert.equal((await call(receiptRoute, { method: 'GET', headers: { authorization: 'Bearer cs_test_wrong' } })).status, 404);
  const receipt = await call(receiptRoute, { method: 'GET', headers: authorization });
  assert.equal(receipt.result.receipt.customer.name, 'Sample Customer');
  assert.equal(receipt.result.receipt.discount, 300);
  const reference = receipt.result.receipt.number;
  assert.match(reference, /^\d{10}-gig$/);
  assert.equal((await storage.read(`order-numbers/${reference}/${id}`)).toString(), `checkout/test/${reference}/`);
  const filenames = ['original', 'preview', 'print'];
  assert.deepEqual((await orderArtworkPaths(storage, id)).sort(), [
    `${reference}/fulfillment-sheet.html`,
    ...['01', '02'].flatMap(line => filenames.map(kind => `${reference}/line-${line}-${kind}.png`)),
  ]);
  const sheet = (await storage.read(`${reference}/fulfillment-sheet.html`)).toString();
  const sheetRows = [...sheet.matchAll(/<tr>\s*<th scope="row">(Design \d+)<\/th>([\s\S]*?)<\/tr>/g)];
  assert.deepEqual(sheetRows.map(([, design, details]) => [design,
    details.match(/data:image\/png;base64,([^"]+)/)[1],
    details.match(/<td class="quantity">(\d+)<\/td>/)[1], details.match(/<code>(.*?)<\/code>/)[1]]), [
    ['Design 01', pngHeaderFixture(800, 800).toString('base64'), '2', 'line-01-print.png'],
    ['Design 02', secondPreview.toString('base64'), '1', 'line-02-print.png'],
  ]);
  const preview = await call(receiptRoute + '&preview=0', { method: 'GET', headers: authorization });
  assert.equal(preview.headers['Content-Type'], 'image/png');
  assert.deepEqual(preview.result, pngHeaderFixture(800, 800));
  assert.equal((await call(receiptRoute + '&preview=0', { method: 'GET' })).status, 404);

  const quantity = Math.floor(product.shipping.freeOver / product.price) + 1;
  const { id: freeOrderId } = await post('session', { accepted: true, attempt, version, items: [{ ...item, quantity }] });
  const zeroTotal = { client_reference_id: freeOrderId, amount_subtotal: quantity * product.price, amount_total: 0,
    shipping_cost: { amount_subtotal: 0 } };
  await webhook('checkout.session.completed', 'no_payment_required', { ...zeroTotal, status: 'open' });
  assert.deepEqual(await orderArtworkPaths(storage, freeOrderId), []);
  await webhook('checkout.session.completed', 'no_payment_required', { ...zeroTotal, status: 'complete' });
  const secondOrderPaths = (await orderArtworkPaths(storage, freeOrderId)).sort();
  assert.deepEqual(secondOrderPaths, [`${reference}/${freeOrderId}/fulfillment-sheet.html`,
    ...filenames.map(kind => `${reference}/${freeOrderId}/line-01-${kind}.png`)]);
  assert.equal((await readOrderRecord(storage, freeOrderId, 'payment')).total, 0);

  const now = Date.now();
  const period = 60 * 86_400_000;
  assert.equal((await purgeDeliveredArtwork(storage, now + period)).deletedOrders, 0);
  await recordArtworkRetention(storage, id, { deliveredAt: new Date(now).toISOString() });
  assert.equal((await purgeDeliveredArtwork(storage, now + period - 1)).deletedOrders, 0);
  await recordArtworkRetention(storage, id, { hold: true });
  assert.equal((await purgeDeliveredArtwork(storage, now + period)).deletedOrders, 0);
  await recordArtworkRetention(storage, id, { hold: false });
  assert.equal((await purgeDeliveredArtwork(storage, now + period)).deletedOrders, 1);
  assert.deepEqual(await orderArtworkPaths(storage, id), []);
  assert.deepEqual((await orderArtworkPaths(storage, freeOrderId)).sort(), secondOrderPaths);
  assert.ok(await readOrderRecord(storage, id, 'payment'));
  assert.equal((await purgeDeliveredArtwork(storage, now + period)).deletedOrders, 0);

  const retryBody = { accepted: true, attempt, version, items: designs };
  assert.deepEqual(await post('session', retryBody), { id, url: stripeSession.url });
  stripeSession.metadata = { pawlaroid_checkout_schema: 'receipt-v1' };
  assert.deepEqual(await post('session', retryBody), { expired: true });
  assert.equal(stripeSession.status, 'expired');
  stripeSession.status = 'open';
  completesDuringExpiry = true;
  assert.deepEqual(await post('session', retryBody), { id, url: origin + '/order/success?order=' + id + '&session_id=' + stripeSession.id });
});
