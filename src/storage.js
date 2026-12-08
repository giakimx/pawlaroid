let connection;
let lastSavedAt = 0;
const backupCache = 'pawlaroid-bag';
const backupKey = '/.pawlaroid/bag';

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

async function readBackup(response) {
  const files = await response.formData();
  const state = JSON.parse(files.get('cart'), (_key, value) =>
    value?.pawlaroidBlob ? files.get(value.pawlaroidBlob) : value);
  return { cart: state };
}

async function saveBackup({ savedAt, state }) {
  const files = new FormData();
  const blobs = new Map();
  files.set('cart', JSON.stringify(state.cart, (_key, value) => {
    if (!(value instanceof Blob)) return value;
    if (!blobs.has(value)) {
      const name = 'photo-' + blobs.size;
      blobs.set(value, name);
      files.set(name, value);
    }
    return { pawlaroidBlob: blobs.get(value) };
  }));
  const cache = await caches.open(backupCache);
  await cache.put(backupKey, new Response(files, { headers: { 'X-Pawlaroid-Saved-At': String(savedAt) } }));
}

export async function load() {
  const [primary, backup] = await Promise.allSettled([
    transact('readonly', store => store.get('shop')),
    Promise.resolve().then(() => caches.match(backupKey, { cacheName: backupCache })),
  ]);
  if (primary.status === 'rejected' && backup.status === 'rejected') throw primary.reason;
  const record = primary.value;
  const backupTime = Number(backup.value?.headers.get('X-Pawlaroid-Saved-At')) || 0;
  lastSavedAt = Math.max(record?.savedAt ?? 0, backupTime);
  if (backupTime > (record?.savedAt ?? 0)) {
    try {
      return { ...(record?.state ?? record), ...await readBackup(backup.value) };
    } catch (error) {
      if (!record) throw error;
    }
  }
  return record?.state ?? record;
}

export async function save(state, saveBag) {
  lastSavedAt = Math.max(lastSavedAt + 1, Date.now());
  const record = { savedAt: lastSavedAt, state };
  const primary = transact('readwrite', store => store.put(record, 'shop'));
  if (!saveBag) return primary;
  const results = await Promise.allSettled([primary, saveBackup(record)]);
  if (results.every(result => result.status === 'rejected')) throw results[0].reason;
}
