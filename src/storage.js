const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('pawlaroid', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('store');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function load() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction('store').objectStore('store').get('shop');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function save(state) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('store', 'readwrite');
    transaction.objectStore('store').put(state, 'shop');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}
