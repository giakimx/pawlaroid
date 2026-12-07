import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { product } from './src/config.js';

const key = process.env.STRIPE_SECRET_KEY;
const secret = process.env.STRIPE_WEBHOOK_SECRET;
const live = /^(sk|rk)_live_/.test(key ?? '');
const orderDirectory = process.env.PAWLAROID_ORDER_DIR;
const countries = (process.env.STRIPE_SHIPPING_COUNTRIES ?? '').split(',').map(value => value.trim()).filter(Boolean);
const shippingRates = (process.env.STRIPE_SHIPPING_RATES ?? '').split(',').map(value => value.trim()).filter(Boolean);
const automaticTax = process.env.STRIPE_AUTOMATIC_TAX;
const publicUrl = process.env.PAWLAROID_PUBLIC_URL;
const origin = publicUrl ? new URL(publicUrl).origin : null;
const mode = key ? (live ? 'live' : 'test') : 'demo';

if (key && (!secret || !orderDirectory || !/^https?:\/\//.test(origin ?? '') || !countries.length || !shippingRates.length ||
    !['true', 'false'].includes(automaticTax) || (live && !origin.startsWith('https://')))) {
  throw new Error('Stripe requires a signing secret, private order directory, storefront URL, shipping countries and rates, and a tax setting. Live mode requires HTTPS.');
}

export const checkoutMode = mode;
const orderIdPattern = /^[a-f0-9]{64}$/;
const attemptPattern = /^[a-f0-9-]{36}$/;
const maxBody = 32 * 1024 * 1024;
const maxLines = 10;
const directory = orderDirectory && resolve(orderDirectory);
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
      throw new CheckoutError(413, 'This order is too large. Try checking out with fewer designs.');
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
  try {
    return JSON.parse(await readFile(join(directory, id + '.' + type + '.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Publish a complete record once, even if two requests arrive simultaneously.
async function saveRecord(id, type, record) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
    await link(temporary, join(directory, id + '.' + type + '.json'));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function validateItem(item) {
  const { size, orientation, quantity, artwork } = item ?? {};
  if (!product.sizes.some(entry => entry.id === size) ||
      !['horizontal', 'vertical'].includes(orientation) ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > product.maxQuantity ||
      typeof artwork !== 'string' || artwork.length > 8 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(artwork)) {
    throw new CheckoutError(400, 'One of the shirt designs could not be accepted.');
  }
  const png = Buffer.from(artwork, 'base64');
  if (png.length < 33 || png.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      ![png.readUInt32BE(16), png.readUInt32BE(20)].every(value => value > 0 && value <= 1200)) {
    throw new CheckoutError(400, 'One of the print files is not a supported PNG.');
  }
  return { size, orientation, quantity, artwork, color: product.color, unitPrice: product.price };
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
  const address = request.socket.remoteAddress;
  const entry = checkoutLimits.get(address) ?? { count: 0, until: now + 60000 };
  if (++entry.count > 30 || checkoutLimits.size >= 10000) {
    throw new CheckoutError(429, 'Too many checkout attempts. Try again in a minute.');
  }
  checkoutLimits.set(address, entry);
}

async function createSession(request, policyVersion) {
  if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') {
    throw new CheckoutError(403, 'Open checkout from the storefront.');
  }
  limitCheckout(request);
  const input = parseJSON(await body(request, maxBody));
  if (input?.accepted !== true || input.version !== policyVersion) {
    throw new CheckoutError(409, 'Reload the cart and acknowledge the current policies to continue.');
  }
  if (typeof input.attempt !== 'string' || !attemptPattern.test(input.attempt) ||
      !Array.isArray(input.items) || !input.items.length || input.items.length > maxLines) {
    throw new CheckoutError(400, 'Checkout supports up to 10 different designs per order.');
  }
  const items = input.items.map(validateItem);
  const currency = product.currency.toLowerCase();
  const id = createHash('sha256').update(JSON.stringify([input.attempt, mode, policyVersion, currency, items])).digest('hex');
  const previous = await readRecord(id, 'session');
  if (previous) {
    const session = await stripe('/' + previous.id);
    if (session.status === 'open') return { url: session.url, id };
    if (session.status === 'complete') return { url: origin + '/order/success?order=' + id, id };
    return { expired: true };
  }

  const order = {
    id, items, currency, livemode: live,
    subtotal: items.reduce((total, item) => total + item.quantity * item.unitPrice, 0),
    policyAcknowledgment: { version: policyVersion, acceptedAt: new Date().toISOString() },
  };
  await saveRecord(id, 'order', order);
  // Stripe can evict idempotency keys after 24 hours. Keep ambiguous retries inside that window.
  const savedOrder = await readRecord(id, 'order');
  if (Date.now() - Date.parse(savedOrder.policyAcknowledgment.acceptedAt) > 23 * 60 * 60 * 1000) {
    throw new CheckoutError(409, 'This checkout needs review. Contact Pawlaroid before attempting another payment.');
  }
  const params = new URLSearchParams({
    mode: 'payment',
    success_url: origin + '/order/success?order=' + id,
    cancel_url: origin + '/cart',
    client_reference_id: id,
    'payment_intent_data[metadata][pawlaroid_order]': id,
    'automatic_tax[enabled]': automaticTax,
    'adaptive_pricing[enabled]': 'false',
  });
  countries.forEach(country => params.append('shipping_address_collection[allowed_countries][]', country));
  shippingRates.forEach((rate, index) => params.set('shipping_options[' + index + '][shipping_rate]', rate));
  items.forEach((item, index) => {
    const field = 'line_items[' + index + ']';
    params.set(field + '[quantity]', String(item.quantity));
    params.set(field + '[price_data][currency]', currency);
    params.set(field + '[price_data][unit_amount]', String(item.unitPrice));
    params.set(field + '[price_data][product_data][name]', product.name);
    params.set(field + '[price_data][product_data][description]', item.color + ' · Size ' + item.size + ' · ' + item.orientation);
  });
  const session = await stripe('', {
    method: 'POST', body: params, headers: { 'Idempotency-Key': id },
  });
  await saveRecord(id, 'session', { id: session.id });
  return { url: session.url, id };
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
  const session = event.data.object;
  const id = session.client_reference_id;
  if (typeof id !== 'string' || !orderIdPattern.test(id) || session.payment_status !== 'paid' || session.livemode !== live) return;
  const order = await readRecord(id, 'order');
  if (!order) return;
  const savedSession = await readRecord(id, 'session');
  if ((savedSession && savedSession.id !== session.id) || session.amount_subtotal !== order.subtotal ||
      session.currency !== order.currency || order.livemode !== session.livemode) {
    throw new Error('Stripe payment does not match saved order ' + id);
  }
  // A signed webhook can recover the session if Stripe created it but the API response was lost.
  if (!savedSession) await saveRecord(id, 'session', { id: session.id });
  await saveRecord(id, 'payment', {
    stripeSession: session.id,
    paymentIntent: session.payment_intent,
    paidAt: new Date(event.created * 1000).toISOString(),
    total: session.amount_total,
    currency: session.currency,
  });
}

export async function checkoutRequest(request, response, url, policyVersion) {
  try {
    if (!key) throw new CheckoutError(404, 'Stripe checkout is unavailable.');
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
    throw new CheckoutError(404, 'Checkout endpoint could not be found.');
  } catch (error) {
    if (!(error instanceof CheckoutError)) console.error('Checkout error', error.code ?? error.message);
    json(response, error.status ?? 500, { error: error.status ? error.message : 'Checkout is temporarily unavailable. Try again.' });
  }
}
