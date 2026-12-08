export const orderIdPattern = /^[a-f0-9]{64}$/;
const retentionDays = 60;
const day = 86_400_000;
const retentionPrefix = 'artwork-retention/';
const filename = /^line-\d{2}-(?:original\.(?:jpg|png|heic)|(?:print|preview)\.png)$/;

export async function readOrderRecord(storage, id, type) {
  const data = await storage.read(id + '.' + type + '.json');
  return data ? JSON.parse(data) : null;
}

export async function orderArtworkPaths(storage, id) {
  if (!orderIdPattern.test(id)) throw new Error('Invalid private order ID.');
  const prefix = id + '/';
  return (await storage.listNames(prefix)).filter(name => filename.test(name)).map(name => prefix + name);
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
