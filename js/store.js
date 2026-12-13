/* Opslag op de telefoon (IndexedDB): boekgegevens, gedownloade bestanden, losse waarden. */
const Store = (() => {
  let dbPromise;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('bladwijzer', 2);
        req.onupgradeneeded = () => {
          const d = req.result, has = n => d.objectStoreNames.contains(n);
          if (!has('books')) d.createObjectStore('books', { keyPath: 'id' }); // titel, auteur, omslag, leespositie
          if (!has('files')) d.createObjectStore('files');                     // gedownloade EPUB's (Blob)
          if (!has('kv')) d.createObjectStore('kv');                           // overig (o.a. paginalocaties)
          if (!has('tts')) d.createObjectStore('tts');                         // voorlees-audio { blob, size, t }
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
    /* Lezen en schrijven in één transactie, zodat gelijktijdige updates
       (leespositie, voorleesplek, omslag) elkaar niet overschrijven. */
    async updateBook(id, patch) {
      let next;
      await run('books', 'readwrite', s => {
        const req = s.get(id);
        req.onsuccess = () => { next = Object.assign(req.result || { id }, patch); s.put(next); };
      });
      return next;
    },
    getFile: id => run('files', 'readonly', s => s.get(id)),
    putFile: (id, blob) => run('files', 'readwrite', s => s.put(blob, id)),
    deleteFile: id => run('files', 'readwrite', s => s.delete(id)),
    fileIds: () => run('files', 'readonly', s => s.getAllKeys()),
    get: k => run('kv', 'readonly', s => s.get(k)),
    set: (k, v) => run('kv', 'readwrite', s => s.put(v, k)),
    del: k => run('kv', 'readwrite', s => s.delete(k)),
    /* voorlees-audio */
    ttsGet: k => run('tts', 'readonly', s => s.get(k)),
    ttsPut: (k, v) => run('tts', 'readwrite', s => s.put(v, k)),
    ttsClear: () => run('tts', 'readwrite', s => s.clear()),
    /* Grootte van de voorleescache; met maxBytes worden de oudste stukken verwijderd tot het past. */
    async ttsTrim(maxBytes = Infinity) {
      const d = await db();
      const items = await new Promise((resolve, reject) => {
        const out = [], tx = d.transaction('tts', 'readonly');
        tx.objectStore('tts').openCursor().onsuccess = e => {
          const c = e.target.result; if (!c) return;
          out.push({ k: c.key, size: c.value.size || 0, t: c.value.t || 0 }); c.continue();
        };
        tx.oncomplete = () => resolve(out); tx.onerror = () => reject(tx.error);
      });
      let total = items.reduce((s, i) => s + i.size, 0);
      if (total <= maxBytes) return total;
      items.sort((a, b) => a.t - b.t);
      const drop = [];
      for (const i of items) { if (total <= maxBytes * 0.9) break; drop.push(i.k); total -= i.size; }
      await run('tts', 'readwrite', s => { drop.forEach(k => s.delete(k)); });
      return total;
    },
  };
})();
