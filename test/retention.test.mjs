import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { filesystemOrderStorage, stageArtwork } from '../order-artwork.mjs';
import { orderArtworkPaths, purgeDeliveredArtwork, readOrderRecord, recordArtworkRetention } from '../order-retention.mjs';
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
    orientation, quantity: 1, size: 'M',
    original: await stageArtwork(storage, attempt, 'original', pngHeaderFixture(7, 9)),
    print: await stageArtwork(storage, attempt, 'print', pngHeaderFixture(Math.round(width * dpi), Math.round(height * dpi))),
    preview: await stageArtwork(storage, attempt, 'preview', pngHeaderFixture(800, 800)),
  };
  const stripeSession = { id: 'cs_test_fixture', url: 'https://checkout.stripe.com/fixture', livemode: false,
    status: 'open', allow_promotion_codes: true };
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
    stripeSession.client_reference_id = body.get('client_reference_id');
    return Response.json(stripeSession);
  });

  async function post(action, data, headers = {}) {
    const request = Readable.from([Buffer.from(JSON.stringify(data))]);
    request.method = 'POST';
    request.headers = { origin, 'content-type': 'application/json', ...headers };
    request.socket = { remoteAddress: '127.0.0.1' };
    const response = {
      writeHead(status) { this.status = status; },
      end(result) { this.result = JSON.parse(result); },
    };
    await checkoutRequest(request, response, new URL('/api/checkout/' + action, origin), version);
    assert.equal(response.status, 200, JSON.stringify(response.result));
    return response.result;
  }

  const { id } = await post('session', { accepted: true, attempt, version, items: [item] });
  assert.deepEqual(await orderArtworkPaths(storage, id), []);
  const session = {
    ...stripeSession, amount_subtotal: product.price, currency: product.currency.toLowerCase(),
    shipping_cost: { amount_subtotal: product.shipping.flatRate }, amount_total: product.price + product.shipping.flatRate - 300,
  };
  function webhook(type, paymentStatus, fields = {}) {
    const now = Math.floor(Date.now() / 1000);
    const event = { type, created: now, data: { object: { ...session, ...fields, payment_status: paymentStatus } } };
    const signature = createHmac('sha256', signingSecret).update(now + '.' + JSON.stringify(event)).digest('hex');
    return post('webhook', event, { 'stripe-signature': 't=' + now + ',v1=' + signature });
  }
  await webhook('checkout.session.completed', 'unpaid');
  assert.deepEqual(await orderArtworkPaths(storage, id), []);
  await webhook('checkout.session.async_payment_succeeded', 'paid');
  await webhook('checkout.session.async_payment_succeeded', 'paid');
  assert.equal((await orderArtworkPaths(storage, id)).length, 3);
  assert.equal((await readOrderRecord(storage, id, 'artwork')).items[0].print.dpi, 300);
  assert.equal((await readOrderRecord(storage, id, 'payment')).total, session.amount_total);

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
  assert.ok(await readOrderRecord(storage, id, 'payment'));
  assert.equal((await purgeDeliveredArtwork(storage, now + period)).deletedOrders, 0);

  const quantity = Math.floor(product.shipping.freeOver / product.price) + 1;
  const { id: freeOrderId } = await post('session', { accepted: true, attempt, version, items: [{ ...item, quantity }] });
  const zeroTotal = { client_reference_id: freeOrderId, amount_subtotal: quantity * product.price, amount_total: 0,
    shipping_cost: { amount_subtotal: 0 } };
  await webhook('checkout.session.completed', 'no_payment_required', { ...zeroTotal, status: 'open' });
  assert.deepEqual(await orderArtworkPaths(storage, freeOrderId), []);
  await webhook('checkout.session.completed', 'no_payment_required', { ...zeroTotal, status: 'complete' });
  assert.equal((await orderArtworkPaths(storage, freeOrderId)).length, 3);
  assert.equal((await readOrderRecord(storage, freeOrderId, 'payment')).total, 0);

  const retryBody = { accepted: true, attempt, version, items: [item] };
  assert.deepEqual(await post('session', retryBody), { id, url: stripeSession.url });
  stripeSession.allow_promotion_codes = null;
  assert.deepEqual(await post('session', retryBody), { expired: true });
  assert.equal(stripeSession.status, 'expired');
  stripeSession.status = 'open';
  completesDuringExpiry = true;
  assert.deepEqual(await post('session', retryBody), { id, url: origin + '/order/success?order=' + id });
});
