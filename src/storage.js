let connection;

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

export function load() {
  return transact('readonly', store => store.get('shop'));
}

export function save(state) {
  return transact('readwrite', store => store.put(state, 'shop'));
}
