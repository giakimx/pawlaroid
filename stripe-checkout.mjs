import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { product } from './src/config.js';
import { mapCheckoutLines } from './src/checkout-batches.js';
import { archiveArtwork, artworkReference, attemptPattern, designNumber, filesystemOrderStorage, InvalidArtwork, maxArtworkBytes, stageArtwork, stagedArtworkPaths, stagePath, validateStagedArtwork } from './order-artwork.mjs';
import { blobOrderStorage } from './blob-order-storage.mjs';
import { readBagBackup, writeBagBackup } from './bag-backup.mjs';
import { purgeDeliveredArtwork, reserveOrderArtworkFolder } from './order-retention.mjs';
import { buildOrderReceipt, orderNumber } from './order-receipt.mjs';
import { gmailTransport, resendTransport, sendOrderConfirmation } from './order-confirmation-email.mjs';
import { saveFulfillmentSheet } from './fulfillment-sheet.mjs';

const key = process.env.STRIPE_SECRET_KEY;
const secret = process.env.STRIPE_WEBHOOK_SECRET;
const live = /^(sk|rk)_live_/.test(key ?? '');
const gmailPassword = process.env.PAWLAROID_GMAIL_APP_PASSWORD;
const resendKey = process.env.PAWLAROID_RESEND_API_KEY?.trim();
const fulfillmentTransport = live && gmailPassword?.trim() ? gmailTransport(gmailPassword) : null;
const confirmationTransport = live && resendKey ? resendTransport(resendKey) : fulfillmentTransport;
const orderDirectory = process.env.PAWLAROID_ORDER_DIR;
const automaticTax = process.env.STRIPE_AUTOMATIC_TAX;
const paymentMethodConfiguration = process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION;
const checkoutSchema = 'receipt-v3';
const hosted = process.env.VERCEL === '1';
const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
const previewUrl = hosted && process.env.VERCEL_ENV !== 'production' && process.env.VERCEL_URL;
const publicUrl = process.env.PAWLAROID_PUBLIC_URL || (previewUrl && `https://${previewUrl}`);
const origin = publicUrl ? new URL(publicUrl).origin : null;
const mode = key ? (live ? 'live' : 'test') : 'demo';

const production = process.env.VERCEL_ENV === 'production';
const stripeReady = Boolean(/^(sk|rk)_(test|live)_/.test(key ?? '') && secret && (hosted ? blobToken : orderDirectory) &&
  /^https?:\/\//.test(origin ?? '') && ['true', 'false'].includes(automaticTax) &&
  (!hosted || (live === production && (!live || process.env.PAWLAROID_ENABLE_LIVE_CHECKOUT === 'true'))) &&
  (!live || origin.startsWith('https://')));
if (key && !stripeReady && !hosted) {
  throw new Error('Stripe requires a signing secret, private order directory, storefront URL, and a tax setting. Live mode requires HTTPS.');
}

export const checkoutMode = key && !stripeReady ? 'unavailable' : mode;
export const calculatesTax = stripeReady && automaticTax === 'true';
const orderIdPattern = /^[a-f0-9]{64}$/;
const localPort = process.env.PORT || '4173';
const allowedOrigins = origin ? [origin] : [`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`];
const maxLines = 10;
const artworkKinds = ['original', 'print', 'preview'];
const batchPrefix = 'batch-paid/';
const pendingPrefix = 'artwork-pending/';
const directory = orderDirectory && resolve(orderDirectory);
const publicFolders = ['assets', 'src'].map(folder => fileURLToPath(new URL('./' + folder + '/', import.meta.url)));
if (directory && publicFolders.some(folder => (directory + '/').startsWith(folder))) {
  throw new Error('PAWLAROID_ORDER_DIR must be outside the public assets and source directories.');
}
const storage = hosted
  ? (stripeReady && blobOrderStorage(blobToken, mode))
  : (directory && filesystemOrderStorage(directory));
export const storesOrderFiles = Boolean(storage);
export const directArtworkUploads = Boolean(storage?.uploadTicket);
const checkoutLimits = new Map();

class CheckoutError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function body(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new CheckoutError(413, 'An order file or request is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJSON(buffer) {
  try {
    return JSON.parse(buffer);
  } catch {
    throw new CheckoutError(400, 'Invalid checkout request.');
  }
}

async function readRecord(id, type) {
  const bytes = await storage.read(id + '.' + type + '.json');
  return bytes ? JSON.parse(bytes) : null;
}

function saveRecord(id, type, record) {
  return storage.writeOnce(id + '.' + type + '.json', JSON.stringify(record, null, 2));
}

function validateItem(item) {
  const { size, orientation, quantity, original, print, preview } = item ?? {};
  if (!product.sizes.some(entry => entry.id === size) ||
      !['horizontal', 'vertical'].includes(orientation) ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > product.maxQuantity) {
    throw new CheckoutError(400, 'One of the shirt designs could not be accepted.');
  }
  return {
    size, orientation, quantity, color: product.color, unitPrice: product.price,
    original: artworkReference(original, 'original'),
    print: artworkReference(print, 'print'),
    preview: preview ? artworkReference(preview, 'preview') : null,
  };
}

async function stripe(path, options = {}) {
  const result = await fetch('https://api.stripe.com/v1/checkout/sessions' + path, {
    ...options,
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + key, ...options.headers },
  });
  if (!result.ok) {
    console.error('Stripe Checkout API error', result.status, result.headers.get('request-id'));
    throw new CheckoutError(502, 'Stripe checkout is temporarily unavailable. Try again.');
  }
  return result.json();
}

function limitCheckout(request) {
  const now = Date.now();
  for (const [address, entry] of checkoutLimits) {
    if (entry.until <= now) checkoutLimits.delete(address);
  }
  const address = (hosted && request.headers['x-vercel-forwarded-for']) || request.socket.remoteAddress;
  const entry = checkoutLimits.get(address) ?? { count: 0, until: now + 60000 };
  if (++entry.count > 2 * (maxLines * artworkKinds.length + 1) + 3 || checkoutLimits.size >= 10000) {
    throw new CheckoutError(429, 'Too many checkout attempts. Try again in a minute.');
  }
  checkoutLimits.set(address, entry);
}

function requireStorefront(request, type) {
  if (!allowedOrigins.includes(request.headers.origin) || request.headers['content-type'] !== type) {
    throw new CheckoutError(403, 'Open checkout from the storefront.');
  }
  limitCheckout(request);
}

async function uploadArtwork(request, url, policyVersion) {
  requireStorefront(request, 'application/octet-stream');
  const attempt = url.searchParams.get('attempt');
  const kind = url.searchParams.get('kind');
  if (request.headers['x-pawlaroid-policy'] !== policyVersion) {
    throw new CheckoutError(409, 'Reload the cart and acknowledge the current policies to continue.');
  }
  if (!attemptPattern.test(attempt ?? '') || !artworkKinds.includes(kind)) {
    throw new CheckoutError(400, 'An order image could not be accepted.');
  }
  return stageArtwork(storage, attempt, kind, await body(request, maxArtworkBytes(kind)));
}

async function ticketForArtwork(request, policyVersion) {
  requireStorefront(request, 'application/json');
  if (request.headers['x-pawlaroid-policy'] !== policyVersion) {
    throw new CheckoutError(409, 'Reload the cart and acknowledge the current policies to continue.');
  }
  const { attempt, kind, size, ...file } = parseJSON(await body(request, 4096)) ?? {};
  if (!attemptPattern.test(attempt ?? '') || !artworkKinds.includes(kind) ||
      !Number.isInteger(size) || size < 1 || size > maxArtworkBytes(kind)) {
    throw new CheckoutError(400, 'An order image could not be accepted.');
  }
  const reference = artworkReference(file, kind);
  const ticket = await storage.uploadTicket(stagePath(attempt, kind, reference), size);
  return { reference, ticket };
}

async function prepareOrder(request, policyVersion) {
  requireStorefront(request, 'application/json');
  const input = parseJSON(await body(request, 64 * 1024));
  if (input?.accepted !== true || input.version !== policyVersion) {
    throw new CheckoutError(409, 'Reload the cart and acknowledge the current policies to continue.');
  }
  if (typeof input.attempt !== 'string' || !attemptPattern.test(input.attempt) ||
      !Array.isArray(input.items) || !input.items.length || input.items.length > maxLines) {
    throw new CheckoutError(400, 'Checkout supports up to 10 different designs per order.');
  }
  const items = input.items.map(validateItem);
  const currency = product.currency.toLowerCase();
  const subtotal = items.reduce((total, item) => total + item.quantity * item.unitPrice, 0);
  const shipping = subtotal > product.shipping.freeOver ? 0 : product.shipping.flatRate;
  // A re-encoded preview must not create a second Stripe session for the same attempt.
  const lineIdentities = items.map(({ preview, ...line }) => line);
  const id = createHash('sha256').update(JSON.stringify([input.attempt, mode, policyVersion, currency, lineIdentities, product.shipping.country, shipping])).digest('hex');
  const existing = await readRecord(id, 'order');
  if (existing) return { order: existing, created: false };
  if (items.some(item => !item.preview)) {
    throw new CheckoutError(409, 'Reload the cart to include the tee preview, then try again.');
  }
  if (key) {
    await validateStagedArtwork(storage, input.attempt, items);
    await storage.protectStaged?.(stagedArtworkPaths(input.attempt, items));
  }
  const order = {
    id, currency, livemode: live, checkoutMode: mode, subtotal, shipping,
    ...(fulfillmentTransport ? { notifyFulfillment: true } : {}),
    ...(key ? { artworkAttempt: input.attempt, items } : { items: await archiveArtwork(storage, id, input.attempt, items) }),
    policyAcknowledgment: { version: policyVersion, acceptedAt: new Date().toISOString() },
  };
  const created = await saveRecord(id, 'order', order);
  return { order: created ? order : await readRecord(id, 'order'), created };
}

async function createSession(request, policyVersion) {
  const { order, created } = await prepareOrder(request, policyVersion);
  const { id, currency, items, shipping } = order;
  const previous = created ? null : await readRecord(id, 'session');
  if (previous) {
    const path = '/' + previous.id;
    let session = await stripe(path);
    if (session.status === 'open') {
      if (session.allow_promotion_codes === true && session.metadata?.pawlaroid_checkout_schema === checkoutSchema &&
          (!paymentMethodConfiguration || session.payment_method_configuration_details?.id === paymentMethodConfiguration)) {
        return { url: session.url, id };
      }
      // Stripe sets promo codes and contact fields when a session is created.
      // Close the old checkout before the browser retries with a new attempt.
      try {
        session = await stripe(path + '/expire', { method: 'POST' });
      } catch (error) {
        session = await stripe(path);
        if (session.status === 'open') throw error;
      }
    }
    if (session.status === 'complete') return { url: receiptUrl(id, session.id), id };
    return { expired: true };
  }

  // Stripe can evict idempotency keys after 24 hours. Keep ambiguous retries inside that window.
  if (Date.now() - Date.parse(order.policyAcknowledgment.acceptedAt) > 23 * 60 * 60 * 1000) {
    throw new CheckoutError(409, 'This checkout needs review. Contact Pawlaroid before attempting another payment.');
  }
  if (order.artworkAttempt) {
    if (!created) await storage.protectStaged?.(stagedArtworkPaths(order.artworkAttempt, items));
    await storage.writeOnce(pendingPrefix + id, 'pending');
  }
  const params = new URLSearchParams({
    mode: 'payment',
    allow_promotion_codes: 'true',
    success_url: receiptUrl(id, '{CHECKOUT_SESSION_ID}'),
    cancel_url: origin + '/cart',
    client_reference_id: id,
    'metadata[pawlaroid_checkout_schema]': checkoutSchema,
    'metadata[pawlaroid_fulfillment_sheet]': '1',
    'payment_intent_data[metadata][pawlaroid_order]': id,
    'automatic_tax[enabled]': automaticTax,
    'adaptive_pricing[enabled]': 'false',
    'shipping_address_collection[allowed_countries][]': product.shipping.country,
    'shipping_options[0][shipping_rate_data][type]': 'fixed_amount',
    'shipping_options[0][shipping_rate_data][display_name]': shipping === 0 ? 'Free U.S. shipping over $100' : 'U.S. ground shipping',
    'shipping_options[0][shipping_rate_data][fixed_amount][amount]': String(shipping),
    'shipping_options[0][shipping_rate_data][fixed_amount][currency]': currency,
    'shipping_options[0][shipping_rate_data][tax_behavior]': 'exclusive',
    'phone_number_collection[enabled]': 'true',
  });
  if (paymentMethodConfiguration) params.set('payment_method_configuration', paymentMethodConfiguration);
  if (confirmationTransport) params.set('metadata[pawlaroid_customer_confirmation]', '1');
  items.forEach((item, index) => {
    const field = 'line_items[' + index + ']';
    params.set(field + '[quantity]', String(item.quantity));
    params.set(field + '[price_data][currency]', currency);
    params.set(field + '[price_data][unit_amount]', String(item.unitPrice));
    params.set(field + '[price_data][product_data][name]', product.name);
    params.set(field + '[price_data][product_data][description]', `Design ${designNumber(index)} · ${item.color} · Size ${item.size} · ${item.orientation}`);
  });
  const session = await stripe('', {
    method: 'POST', body: params, headers: { 'Idempotency-Key': id },
  });
  await saveRecord(id, 'session', { id: session.id });
  return { url: session.url, id };
}

function receiptUrl(id, sessionId) {
  return `${origin}/order/success?order=${id}&session_id=${sessionId}`;
}

function verifiedEvent(raw, header = '') {
  const values = header.split(',').map(part => part.trim().split('='));
  const timestamp = values.find(([name]) => name === 't')?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    throw new CheckoutError(400, 'Invalid Stripe signature.');
  }
  const digest = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  const valid = values.some(([name, value]) => name === 'v1' && /^[a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(digest, Buffer.from(value, 'hex')));
  if (!valid) throw new CheckoutError(400, 'Invalid Stripe signature.');
  return parseJSON(raw);
}

async function handleWebhook(request) {
  const event = verifiedEvent(await body(request, 1024 * 1024), request.headers['stripe-signature']);
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return;
  await settleSession(event.data.object, new Date(event.created * 1000).toISOString());
}

function checkoutSettled(session) {
  return session.payment_status === 'paid' || (session.status === 'complete' &&
    session.payment_status === 'no_payment_required' && session.amount_total === 0);
}

async function settleSession(session, paidAt) {
  const id = session.client_reference_id;
  if (typeof id !== 'string' || !orderIdPattern.test(id) || session.livemode !== live) return;
  const order = await readRecord(id, 'order');
  if (!order) return;
  const savedSession = await readRecord(id, 'session');
  if ((savedSession && savedSession.id !== session.id) || session.amount_subtotal !== order.subtotal ||
      session.currency !== order.currency || order.livemode !== session.livemode ||
      (order.shipping !== undefined && (session.shipping_cost?.amount_subtotal ?? 0) !== order.shipping)) {
    throw new Error('Stripe payment does not match saved order ' + id);
  }
  // A signed webhook can recover the session if Stripe created it but the API response was lost.
  if (!savedSession) await saveRecord(id, 'session', { id: session.id });
  if (!checkoutSettled(session)) return;
  let payment = await readRecord(id, 'payment');
  let archive = order.artworkAttempt ? await readRecord(id, 'artwork') : null;
  const batchUnits = payment
    ? payment.batchUnits
    : order.items.reduce((sum, item) => sum + item.quantity, 0);
  if (!payment) {
    const number = orderNumber(paidAt, session.customer_details?.email ?? session.customer_email);
    if (order.artworkAttempt && !archive) {
      const { number: reservedNumber, folder } = await reserveOrderArtworkFolder(storage, id, number);
      const items = await archiveArtwork(storage, folder, order.artworkAttempt, order.items);
      archive = { items, folder, orderNumber: reservedNumber };
      if (!await saveRecord(id, 'artwork', archive)) archive = await readRecord(id, 'artwork');
    }
    payment = {
      stripeSession: session.id,
      paymentIntent: session.payment_intent,
      paidAt,
      total: session.amount_total,
      currency: session.currency,
      batchUnits,
      orderNumber: archive?.orderNumber ?? number,
    };
    if (!await saveRecord(id, 'payment', payment)) payment = await readRecord(id, 'payment');
  }
  if (payment.orderNumber) {
    await storage.writeOnce(`order-numbers/${payment.orderNumber}/${id}`, `checkout/${mode}/${archive?.folder ?? id}/`);
  }
  if (batchUnits) await storage.writeOnce(`${batchPrefix}${id}-${batchUnits}`, 'paid');
  const artworkReady = session.metadata?.pawlaroid_fulfillment_sheet === '1' && archive && !(await readRecord(id, 'artwork-purged'));
  if (artworkReady) {
    await saveFulfillmentSheet(storage, archive.folder ?? id, payment.orderNumber, archive.items);
  }
  if (confirmationTransport && session.metadata?.pawlaroid_customer_confirmation === '1') {
    const sent = await sendOrderConfirmation(storage, confirmationTransport, id,
      buildOrderReceipt(order, payment, session), receiptUrl(id, session.id), archive?.items ?? order.items,
      fulfillmentTransport && order.notifyFulfillment && artworkReady ? archive.folder ?? id : null,
      fulfillmentTransport);
    if (!sent) return;
  }
  if (order.artworkAttempt) await storage.remove([pendingPrefix + id]);
}

async function sendReceipt(request, response, url) {
  const id = url.searchParams.get('order');
  const sessionId = request.headers.authorization?.match(/^Bearer (cs_(?:test|live)_[A-Za-z0-9]+)$/)?.[1];
  if (!sessionId || !orderIdPattern.test(id ?? '') || (await readRecord(id, 'session'))?.id !== sessionId) {
    throw new CheckoutError(404, 'Order receipt could not be found.');
  }
  const payment = await readRecord(id, 'payment');
  if (!payment) return json(response, 200, { paid: false });
  const order = await readRecord(id, 'order');
  if (!order) throw new CheckoutError(404, 'Order receipt could not be found.');

  const line = url.searchParams.get('preview');
  if (line !== null) {
    const artwork = order.artworkAttempt ? await readRecord(id, 'artwork') : order;
    const path = /^\d+$/.test(line) && artwork?.items[Number(line)]?.preview?.path;
    const image = path && await storage.read(path, maxArtworkBytes('preview'));
    if (!image) throw new CheckoutError(404, 'Order preview could not be found.');
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    return response.end(image);
  }

  const session = await stripe('/' + sessionId);
  return json(response, 200, { paid: true, receipt: buildOrderReceipt(order, payment, session) });
}

async function maintainPendingArtwork() {
  const ids = (await storage.listNames(pendingPrefix)).filter(id => orderIdPattern.test(id));
  let errors = 0;
  await mapCheckoutLines(ids, async id => {
    try {
      const record = await readRecord(id, 'session');
      if (!record) {
        const order = await readRecord(id, 'order');
        // Allow signed Stripe callbacks to recover an ambiguous session-creation response.
        if (order && Date.now() - Date.parse(order.policyAcknowledgment.acceptedAt) > 2 * 86_400_000) {
          await storage.remove([pendingPrefix + id]);
        }
        return;
      }
      const session = await stripe('/' + record.id + '?expand[]=payment_intent');
      if (checkoutSettled(session)) {
        // Webhook events carry the PaymentIntent ID as a string.
        const intent = session.payment_intent;
        await settleSession({ ...session, payment_intent: intent?.id ?? intent }, new Date().toISOString());
      } else if (session.status === 'expired' || (session.status === 'complete' &&
          ['canceled', 'requires_payment_method'].includes(session.payment_intent?.status))) {
        await storage.remove([pendingPrefix + id]);
      } else {
        const order = await readRecord(id, 'order');
        if (order?.artworkAttempt) await storage.protectStaged?.(stagedArtworkPaths(order.artworkAttempt, order.items));
      }
    } catch (error) {
      errors++;
      console.error('Pending artwork maintenance failed', id, error.code ?? error.message);
    }
  });
  return errors;
}

export async function checkoutRequest(request, response, url, policyVersion) {
  try {
    if (hosted && stripeReady && url.pathname === '/api/checkout/bag') {
      if (request.method === 'GET') return await readBagBackup(request, response, blobToken);
      if (request.method === 'POST') {
        requireStorefront(request, 'application/json');
        return await writeBagBackup(request, response, blobToken, parseJSON(await body(request, 4096)));
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/checkout/batch-count') {
      const names = stripeReady ? await storage.listNames(batchPrefix) : [];
      const units = names.reduce((sum, name) => {
        const match = name.match(/^[a-f0-9]{64}-(\d+)$/);
        return sum + Number(match?.[1] ?? 0);
      }, 0);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=0, s-maxage=15' });
      return response.end(JSON.stringify({ count: product.batch.startingCount + units }));
    }
    if (directArtworkUploads && request.method === 'POST' && url.pathname === '/api/checkout/upload-token') {
      return json(response, 200, await ticketForArtwork(request, policyVersion));
    }
    if (storage && !directArtworkUploads && request.method === 'PUT' && url.pathname === '/api/checkout/artwork') {
      return json(response, 200, await uploadArtwork(request, url, policyVersion));
    }
    if (storage && !key && request.method === 'POST' && url.pathname === '/api/checkout/demo-order') {
      const { order } = await prepareOrder(request, policyVersion);
      return json(response, 200, { id: 'DEMO-' + order.id.slice(0, 8).toUpperCase(), archiveId: order.id });
    }
    if (!stripeReady) throw new CheckoutError(404, 'Stripe checkout is unavailable.');
    if (request.method === 'GET' && url.pathname === '/api/checkout/artwork-retention') {
      const cronSecret = process.env.CRON_SECRET;
      if (!cronSecret || request.headers.authorization !== `Bearer ${cronSecret}`) {
        throw new CheckoutError(401, 'Unauthorized.');
      }
      const pendingErrors = await maintainPendingArtwork();
      const result = await purgeDeliveredArtwork(storage);
      return json(response, pendingErrors || result.errors ? 500 : 200, { ...result, pendingErrors });
    }
    if (request.method === 'POST' && url.pathname === '/api/checkout/session') {
      return json(response, 200, await createSession(request, policyVersion));
    }
    if (request.method === 'POST' && url.pathname === '/api/checkout/webhook') {
      await handleWebhook(request);
      return json(response, 200, { received: true });
    }
    if (request.method === 'GET' && url.pathname === '/api/checkout/status') {
      const id = url.searchParams.get('order');
      if (!orderIdPattern.test(id ?? '') || !(await readRecord(id, 'session'))) {
        throw new CheckoutError(404, 'Order reference could not be found.');
      }
      const payment = await readRecord(id, 'payment');
      return json(response, 200, { paid: Boolean(payment) });
    }
    if (request.method === 'GET' && url.pathname === '/api/checkout/receipt') {
      return await sendReceipt(request, response, url);
    }
    throw new CheckoutError(404, 'Checkout endpoint could not be found.');
  } catch (error) {
    if (error instanceof InvalidArtwork) return json(response, 400, { error: error.message });
    if (!(error instanceof CheckoutError)) console.error('Checkout error', error.code ?? error.message);
    json(response, error.status ?? 500, { error: error.status ? error.message : 'Checkout is temporarily unavailable. Try again.' });
  }
}
