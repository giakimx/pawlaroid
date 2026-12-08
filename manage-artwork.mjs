import { blobOrderStorage } from './blob-order-storage.mjs';
import { filesystemOrderStorage } from './order-artwork.mjs';
import { orderArtworkPaths, orderIdPattern, purgeDeliveredArtwork, readOrderRecord, recordArtworkRetention } from './order-retention.mjs';

const [action, id, date] = process.argv.slice(2);
const { BLOB_READ_WRITE_TOKEN: token, PAWLAROID_ORDER_DIR: directory, STRIPE_SECRET_KEY: stripeKey,
  PAWLAROID_ARTWORK_MODE: mode } = process.env;
if (token && !['test', 'live'].includes(mode)) throw new Error('Select the Blob namespace with PAWLAROID_ARTWORK_MODE=test or live.');
if (!token && !directory) throw new Error('Set BLOB_READ_WRITE_TOKEN or PAWLAROID_ORDER_DIR.');
const storage = token ? blobOrderStorage(token, mode) : filesystemOrderStorage(directory);

async function legacyStatus(id) {
  if (await readOrderRecord(storage, id, 'payment')) return 'paid';
  const sessionRecord = await readOrderRecord(storage, id, 'session');
  if (!sessionRecord || !/^cs_(test|live)_[a-zA-Z0-9]+$/.test(sessionRecord.id)) return 'review-no-session';
  if (!stripeKey) return 'review-stripe-key-needed';
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions/' + sessionRecord.id, {
    headers: { Authorization: 'Bearer ' + stripeKey },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return 'review-stripe-lookup-failed';
  const session = await response.json();
  if (session.client_reference_id !== id || (token && session.livemode !== (mode === 'live'))) return 'review-session-mismatch';
  return session.status === 'expired' && session.payment_status === 'unpaid' ? 'expired-unpaid' : 'review-' + session.status;
}

switch (action) {
  case 'delivered':
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(date ?? '')) {
      throw new Error('Supply a confirmed ISO delivery timestamp with a timezone.');
    }
    console.log(await recordArtworkRetention(storage, id, { deliveredAt: date }));
    break;
  case 'hold':
  case 'release':
    console.log(await recordArtworkRetention(storage, id, { hold: action === 'hold' }));
    break;
  case 'purge-delivered':
    console.log(await purgeDeliveredArtwork(storage));
    break;
  case 'audit-legacy': {
    const ids = new Set((await storage.listNames('')).map(name => name.split(/[/.]/)[0]).filter(id => orderIdPattern.test(id)));
    const counts = {};
    for (const id of ids) {
      const order = await readOrderRecord(storage, id, 'order');
      if (order?.artworkAttempt || !(await orderArtworkPaths(storage, id)).length) continue;
      const status = await legacyStatus(id);
      counts[status] = (counts[status] ?? 0) + 1;
      if (status !== 'paid') console.log(status, id);
    }
    console.log(counts);
    break;
  }
  case 'purge-legacy': {
    if (!orderIdPattern.test(id ?? '') || (await readOrderRecord(storage, id, 'order'))?.artworkAttempt ||
        await legacyStatus(id) !== 'expired-unpaid') {
      throw new Error('The order must have legacy artwork and a verified expired, unpaid Stripe session.');
    }
    const paths = await orderArtworkPaths(storage, id);
    await storage.remove(paths);
    console.log('Deleted legacy artwork files:', paths.length);
    break;
  }
  default:
    throw new Error('Use delivered ORDER_ID TIMESTAMP, hold ORDER_ID, release ORDER_ID, purge-delivered, audit-legacy, or purge-legacy ORDER_ID.');
}
