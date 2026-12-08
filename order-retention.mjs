import { fulfillmentSheetFilename } from './fulfillment-sheet.mjs';

export const orderIdPattern = /^[a-f0-9]{64}$/;
const retentionDays = 60;
const day = 86_400_000;
const retentionPrefix = 'artwork-retention/';
const filename = /^line-\d{2}-(?:original\.(?:jpg|png|heic)|(?:print|preview)\.png)$/;
const numberPattern = /^\d{10}-[a-z]{3}$/;

export async function readOrderRecord(storage, id, type) {
  const data = await storage.read(id + '.' + type + '.json');
  return data ? JSON.parse(data) : null;
}

export async function orderArtworkPaths(storage, id) {
  if (!orderIdPattern.test(id)) throw new Error('Invalid private order ID.');
  const archive = await readOrderRecord(storage, id, 'artwork');
  if (archive?.folder && (!numberPattern.test(archive.orderNumber) ||
      ![archive.orderNumber, `${archive.orderNumber}/${id}`].includes(archive.folder))) {
    throw new Error('Invalid saved artwork folder.');
  }
  const prefix = (archive?.folder ?? id) + '/';
  return (await storage.listNames(prefix)).filter(name => filename.test(name) || name === fulfillmentSheetFilename).map(name => prefix + name);
}

export async function reserveOrderArtworkFolder(storage, id, proposedNumber) {
  if (!orderIdPattern.test(id) || !numberPattern.test(proposedNumber)) throw new Error('Invalid order artwork reference.');
  // Persist the display number before writing images so retries reuse the same destination.
  const referencePath = id + '.artwork-number.json';
  await storage.writeOnce(referencePath, JSON.stringify({ number: proposedNumber }));
  const { number } = await readOrderRecord(storage, id, 'artwork-number');
  const primaryPath = `order-numbers/${number}/.primary`;
  const reserved = await storage.writeOnce(primaryPath, id);
  const ownsFolder = reserved || (await storage.read(primaryPath))?.toString() === id;
  return { number, folder: ownsFolder ? number : `${number}/${id}` };
}

async function retentionRecord(storage, id) {
  const data = await storage.read(retentionPrefix + id);
  return data ? JSON.parse(data) : {};
}

export async function recordArtworkRetention(storage, id, change) {
  if (!orderIdPattern.test(id) || !(await readOrderRecord(storage, id, 'payment'))) {
    throw new Error('A paid private order ID is required.');
  }
  if (await readOrderRecord(storage, id, 'artwork-purged')) throw new Error('This order’s files have already been deleted.');
  const previous = await retentionRecord(storage, id);
  if (change.deliveredAt !== undefined) {
    const delivered = Date.parse(change.deliveredAt);
    if (!Number.isFinite(delivered) || delivered > Date.now()) throw new Error('Enter a confirmed delivery timestamp in the past.');
    change = { ...change, deliveredAt: new Date(delivered).toISOString() };
  }
  const record = { ...previous, ...change };
  await storage.write(retentionPrefix + id, JSON.stringify(record));
  return record;
}

export async function purgeDeliveredArtwork(storage, now = Date.now()) {
  let deletedOrders = 0;
  let errors = 0;
  for (const id of await storage.listNames(retentionPrefix)) {
    if (!orderIdPattern.test(id)) continue;
    try {
      const eligible = record => !record.hold && Date.parse(record.deliveredAt) + retentionDays * day <= now;
      if (!eligible(await retentionRecord(storage, id)) || !(await readOrderRecord(storage, id, 'payment'))) continue;
      const paths = await orderArtworkPaths(storage, id);
      if (!eligible(await retentionRecord(storage, id))) continue;
      await storage.remove(paths);
      await storage.writeOnce(id + '.artwork-purged.json', JSON.stringify({ purgedAt: new Date(now).toISOString() }));
      await storage.remove([retentionPrefix + id]);
      deletedOrders++;
    } catch (error) {
      errors++;
      console.error('Artwork retention maintenance failed', id, error.code ?? error.message);
    }
  }
  return { deletedOrders, errors };
}
