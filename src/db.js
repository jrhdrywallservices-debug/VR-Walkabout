// Minimal IndexedDB wrapper: `media` (imported files) and `projects` stores.

const DB_NAME = 'vr-walkabout';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('media')) {
          db.createObjectStore('media', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'name' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export const dbPut = (store, value) => tx(store, 'readwrite', (s) => s.put(value));
export const dbGet = (store, key) => tx(store, 'readonly', (s) => s.get(key));
export const dbGetAll = (store) => tx(store, 'readonly', (s) => s.getAll());
export const dbDelete = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
