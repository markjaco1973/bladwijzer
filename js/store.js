/* Opslag op de telefoon (IndexedDB): boekgegevens, gedownloade bestanden, losse waarden. */
const Store = (() => {
  let dbPromise;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('bladwijzer', 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          d.createObjectStore('books', { keyPath: 'id' }); // titel, auteur, omslag, leespositie
          d.createObjectStore('files');                     // gedownloade EPUB's (Blob)
          d.createObjectStore('kv');                        // overig (o.a. paginalocaties)
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function run(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Opslaan mislukt (telefoon vol?)'));
    });
  }
  return {
    getBook: id => run('books', 'readonly', s => s.get(id)),
    allBooks: () => run('books', 'readonly', s => s.getAll()),
    putBook: b => run('books', 'readwrite', s => s.put(b)),
    async updateBook(id, patch) {
      const cur = (await this.getBook(id)) || { id };
      const next = Object.assign(cur, patch);
      await this.putBook(next);
      return next;
    },
    getFile: id => run('files', 'readonly', s => s.get(id)),
    putFile: (id, blob) => run('files', 'readwrite', s => s.put(blob, id)),
    deleteFile: id => run('files', 'readwrite', s => s.delete(id)),
    fileIds: () => run('files', 'readonly', s => s.getAllKeys()),
    get: k => run('kv', 'readonly', s => s.get(k)),
    set: (k, v) => run('kv', 'readwrite', s => s.put(v, k)),
    del: k => run('kv', 'readwrite', s => s.delete(k)),
  };
})();
