/* db.js — minimal IndexedDB wrapper. Stores: cards (id), reviews (k = "cardId|time"), meta (k). */
const DB = (function () {
  'use strict';
  let db = null;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('recall', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('cards')) d.createObjectStore('cards', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('reviews')) d.createObjectStore('reviews', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }

  function tx(stores, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let result;
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
      result = fn(t);
    });
  }

  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  return {
    open,
    all: store => tx([store], 'readonly', t => reqP(t.objectStore(store).getAll())).then(p => p),
    put: (store, obj) => tx([store], 'readwrite', t => { t.objectStore(store).put(obj); }),
    putMany: (store, arr) => tx([store], 'readwrite', t => { const s = t.objectStore(store); arr.forEach(o => s.put(o)); }),
    del: (store, key) => tx([store], 'readwrite', t => { t.objectStore(store).delete(key); }),
    clear: store => tx([store], 'readwrite', t => { t.objectStore(store).clear(); }),
    getMeta: key => tx(['meta'], 'readonly', t => reqP(t.objectStore('meta').get(key))).then(r => (r ? r.v : undefined)),
    setMeta: (key, v) => tx(['meta'], 'readwrite', t => { t.objectStore('meta').put({ k: key, v }); }),
  };
})();
