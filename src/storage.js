let connection;
let lastSavedAt = 0;
const backupCache = 'pawlaroid-bag';
const backupKey = '/.pawlaroid/bag';
const bagFile = 'pawlaroid-bag';

function openDatabase() {
  if (connection) return connection;

  const pending = new Promise((resolve, reject) => {
    const request = indexedDB.open('pawlaroid', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('store');
    request.onblocked = () => reject(new DOMException('Browser storage is blocked by another tab.', 'InvalidStateError'));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (connection !== pending) {
        db.close();
        return;
      }
      db.onclose = forgetConnection;
      db.onversionchange = () => {
        db.close();
        forgetConnection();
      };
      resolve(db);
    };
  });
  function forgetConnection() {
    if (connection === pending) connection = undefined;
  }
  connection = pending;
  pending.catch(forgetConnection);
  return pending;
}

async function transact(mode, operation) {
  const pending = openDatabase();
  const run = async (attempt) => {
    const db = await attempt;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('store', mode);
      transaction.onabort = () => reject(transaction.error ?? new DOMException('Browser storage operation interrupted.', 'AbortError'));
      const request = operation(transaction.objectStore('store'));
      transaction.oncomplete = () => resolve(request.result);
    });
  };
  try {
    return await run(pending);
  } catch (error) {
    if (!['InvalidStateError', 'AbortError', 'UnknownError'].includes(error.name)) throw error;
    if (connection === pending) {
      connection = undefined;
      pending.then(db => db.close(), () => {});
    }
    return run(openDatabase());
  }
}

async function readBag(response) {
  const files = await response.formData();
  const photos = new Map();
  await Promise.all(Array.from(files, async ([name, value]) => {
    if (value instanceof Blob) photos.set(name, new Blob([await value.arrayBuffer()], { type: value.type }));
  }));
  return JSON.parse(files.get('cart'), (_key, value) => {
    if (!value?.pawlaroidBlob) return value;
    if (!photos.has(value.pawlaroidBlob)) throw new Error('A saved bag photo is missing.');
    return photos.get(value.pawlaroidBlob);
  });
}

function encodeBag(cart, savedAt) {
  const files = new FormData();
  const blobs = new Map();
  files.set('cart', JSON.stringify(cart, (_key, value) => {
    if (!(value instanceof Blob)) return value;
    if (!blobs.has(value)) {
      const name = 'photo-' + blobs.size;
      blobs.set(value, name);
      files.set(name, value);
    }
    return { pawlaroidBlob: blobs.get(value) };
  }));
  return new Response(files, { headers: { 'X-Pawlaroid-Saved-At': String(savedAt) } });
}

async function saveBackup(response) {
  const cache = await caches.open(backupCache);
  await cache.put(backupKey, response);
}

async function readFileBackup() {
  const root = await navigator.storage.getDirectory();
  try {
    const file = await (await root.getFileHandle(bagFile)).getFile();
    const prefix = await file.slice(0, 512).text();
    const end = prefix.indexOf('\n');
    if (end === -1) throw new Error('Invalid bag backup.');
    const { savedAt, type } = JSON.parse(prefix.slice(0, end));
    return { savedAt, response: new Response(file.slice(end + 1), { headers: { 'Content-Type': type } }) };
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    return undefined;
  }
}

async function saveFileBackup(response, savedAt) {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(bagFile, { create: true });
  const stream = await file.createWritable();
  try {
    const header = JSON.stringify({ savedAt, type: response.headers.get('Content-Type') }) + '\n';
    await stream.write(new Blob([header, await response.blob()]));
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
}

export async function load() {
  const [oldShop, studio, bag, backup, fileBackup] = await Promise.allSettled([
    transact('readonly', store => store.get('shop')),
    transact('readonly', store => store.get('studio')),
    transact('readonly', store => store.get('bag')),
    Promise.resolve().then(() => caches.match(backupKey, { cacheName: backupCache })),
    readFileBackup(),
  ]);
  if ([oldShop, studio, bag, backup, fileBackup].every(result => result.status === 'rejected')) throw oldShop.reason;
  const oldRecord = oldShop.value;
  const oldState = oldRecord?.state ?? oldRecord;
  const bags = [];
  if (oldState?.cart) bags.push({ savedAt: oldRecord.savedAt ?? 0, legacy: oldState.cart });
  if (bag.value) bags.push({ savedAt: bag.value.savedAt, response: new Response(bag.value.bytes, {
    headers: { 'Content-Type': bag.value.type },
  }) });
  if (backup.value) bags.push({ savedAt: Number(backup.value.headers.get('X-Pawlaroid-Saved-At')) || 0, response: backup.value });
  if (fileBackup.value) bags.push(fileBackup.value);
  bags.sort((a, b) => b.savedAt - a.savedAt);
  lastSavedAt = bags[0]?.savedAt ?? 0;
  const draftState = { ...oldState, ...studio.value };
  for (const record of bags) {
    try {
      return { ...draftState, cart: record.legacy ?? await readBag(record.response) };
    } catch (error) {
      if (record === bags.at(-1)) throw error;
    }
  }
  return draftState;
}

export async function save(state, saveBag) {
  const { cart, ...studio } = state;
  const savedStudio = transact('readwrite', store => store.put(studio, 'studio'));
  if (!saveBag) return savedStudio;
  const savedAt = lastSavedAt = Math.max(lastSavedAt + 1, Date.now());
  const response = encodeBag(cart, savedAt);
  const type = response.headers.get('Content-Type');
  const primary = response.clone().arrayBuffer()
    .then(bytes => transact('readwrite', store => store.put({ bytes, type, savedAt }, 'bag')));
  const results = await Promise.allSettled([primary, saveBackup(response.clone()), savedStudio]);
  if (results.slice(0, 2).some(result => result.status === 'rejected')) {
    try {
      await saveFileBackup(response, savedAt);
    } catch (error) {
      if (results.slice(0, 2).every(result => result.status === 'rejected')) throw error;
    }
  }
}
