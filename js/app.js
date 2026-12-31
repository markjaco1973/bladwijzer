/* Bladwijzer — bibliotheek + lezer */
(() => {
  'use strict';

  /* ---------- hulpjes ---------- */
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'html') n.innerHTML = v;
      else n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(k));
    return n;
  }
  const icon = path => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = path; return s; };
  const ICONS = {
    cloudDown: '<path d="M19 18H6a4 4 0 0 1-.6-8A6 6 0 0 1 17 8.1 5 5 0 0 1 19 18zM12 9v5m-2.5-2.5L12 14l2.5-2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    check: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.5 14.5-4-4 1.4-1.4 2.6 2.6 5.6-5.6 1.4 1.4z"/>',
    more: '<path d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>',
    folder: '<path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z"/>',
    phone: '<path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 3v13h10V5z"/>',
    sun: '<path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11 1h2v3h-2zm0 19h2v3h-2zM1 11h3v2H1zm19 0h3v2h-3z"/>',
    text: '<path d="M9 4h2l5 14h-2l-1.3-3.6H7.3L6 18H4zm-1 8.4h4L10 6.8z"/>',
  };
  let toastTimer;
  function toast(msg, ms = 3200) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
  }
  const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' kB';
  const cleanName = n => String(n || '').replace(/\.epub$/i, '').replace(/[_]+/g, ' ').trim();
  const hash = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
  /* 0,782 -> '78,2%' (naar beneden afgerond, zodat 100% pas aan het eind staat) */
  const fmtPct = p => (Math.floor((p || 0) * 1000) / 10).toFixed(1).replace('.', ',') + '%';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const online = () => navigator.onLine;

  /* ---------- instellingen ---------- */
  const DEFAULTS = { fontSize: 20, lineHeight: 1.55, margin: 18, font: 'orig', align: 'justify', theme: 'sepia', brightness: 100, warmth: 0, keepAwake: true, ttsVoice: '', ttsRate: 1, flow: 'paged' };
  const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('bw.reader') || '{}'));
  // eenmalig: de keuze voor de Gemini-stem overnemen (daarna gewoon te wijzigen)
  if (!settings.ttsGemini) { settings.ttsVoice = 'Gemini-Algieba'; settings.ttsGemini = true; localStorage.setItem('bw.reader', JSON.stringify(settings)); }
  const saveSettings = () => localStorage.setItem('bw.reader', JSON.stringify(settings));
  const THEMES = {
    day:   { bg: '#fbf8f1', fg: '#1f1d1a', link: '#8a3324' },
    sepia: { bg: '#f1e4c8', fg: '#3b2d1e', link: '#8a3324' },
    green: { bg: '#d9e6d0', fg: '#1f2e1f', link: '#2f5d3a' },
    night: { bg: '#23272e', fg: '#c9ccd1', link: '#e0a27a' },
    black: { bg: '#000000', fg: '#a8a8a8', link: '#c98d6a' },
  };
  const FONTS = { serif: "'Noto Serif', 'Literata', Georgia, serif", sans: "Roboto, 'Noto Sans', 'Segoe UI', sans-serif" };
  const STEPS = { fontSize: [1, 12, 40], lineHeight: [0.05, 1, 2.4], margin: [2, 0, 48] };

  /* ---------- toestand ---------- */
  let deviceIds = new Set();                 // boeken die op de telefoon staan
  const downloading = new Map();             // id -> voortgang 0..1
  let folder = JSON.parse(localStorage.getItem('bw.folder') || 'null'); // gekozen boekenmap
  let driveStack = folder ? [folder] : [];   // submappen-pad in de Drive-tab
  let currentTab = localStorage.getItem('bw.tab') || 'drive';

  /* =====================================================================
     BIBLIOTHEEK
     ===================================================================== */
  function coverEl(meta, title) {
    if (meta && meta.cover) return el('div', { class: 'cover' }, el('img', { src: meta.cover, alt: '' }));
    const h = hash(title) % 360;
    return el('div', { class: 'cover gen', style: `background:linear-gradient(160deg,hsl(${h} 38% 38%),hsl(${(h + 30) % 360} 45% 22%))` }, el('span', {}, title));
  }
  const pbar = pct => el('div', { class: 'pbar' }, el('i', { style: `width:${Math.round((pct || 0) * 100)}%` }));

  const posKey = id => 'bw.pos.' + id;
  /* Posities die nog niet in de database stonden (app plotseling afgesloten) alsnog overnemen. */
  async function syncPositions() {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('bw.pos.')) continue;
      const id = k.slice(7), quick = JSON.parse(localStorage.getItem(k) || 'null');
      if (!quick || !quick.cfi) continue;
      const b = await Store.getBook(id).catch(() => null);
      if (b && b.deleted) { localStorage.removeItem(k); continue; }
      if (b && (!b.pos || !b.pos.t || quick.t > b.pos.t)) await Store.updateBook(id, { pos: quick, lastRead: Math.max(b.lastRead || 0, quick.t) }).catch(() => {});
    }
  }

  async function renderLibrary() {
    if (!renderLibrary.synced) { renderLibrary.synced = true; await syncPositions(); }
    deviceIds = new Set(await Store.fileIds());
    $('#offline-banner').hidden = online();
    await renderContinue();
    if (currentTab === 'drive') await renderDrive(); else await renderDevice();
  }

  async function renderContinue() {
    const box = $('#continue');
    const books = (await Store.allBooks()).filter(b => b.lastRead && (deviceIds.has(b.id) || (b.source === 'drive' && online())));
    books.sort((a, b) => b.lastRead - a.lastRead);
    const b = books[0];
    box.hidden = !b; box.innerHTML = '';
    if (!b) return;
    const title = b.title || cleanName(b.name);
    box.append(el('button', { class: 'continue-card', onclick: () => tapBook(b) },
      coverEl(b, title),
      el('div', { style: 'flex:1;min-width:0' },
        el('div', { class: 'k' }, 'Verder lezen'),
        el('div', { class: 't' }, title),
        pbar(b.pos && b.pos.pct),
        el('div', { style: 'font-size:12.5px;opacity:.75;margin-top:6px' },
          (b.pos && b.pos.pct ? fmtPct(b.pos.pct) + ' gelezen' : 'Net begonnen') + (b.pos && b.pos.chapter ? ' · ' + b.pos.chapter : ''))
      )));
  }

  function bookRow(entry, meta, { menu = false } = {}) {
    const title = (meta && meta.title) || cleanName(entry.name);
    const onDevice = deviceIds.has(entry.id);
    const prog = downloading.get(entry.id);
    const canRead = onDevice || online();
    let act;
    if (prog != null) act = el('span', { class: 'dl-progress' }, Math.round(prog * 100) + '%');
    else if (menu) act = el('button', { class: 'icon-btn act', 'aria-label': 'Meer', onclick: e => { e.stopPropagation(); bookMenu(entry, meta); } }, icon(ICONS.more));
    else if (onDevice) act = el('button', { class: 'icon-btn act on', 'aria-label': 'Op telefoon — opties', onclick: e => { e.stopPropagation(); bookMenu(entry, meta); } }, icon(ICONS.check));
    else act = el('button', { class: 'icon-btn act', 'aria-label': 'Download naar telefoon', disabled: !online() || null, onclick: e => { e.stopPropagation(); downloadBook(entry); } }, icon(ICONS.cloudDown));

    const metaLine = [];
    if (meta && meta.pos && meta.pos.pct) metaLine.push(pbar(meta.pos.pct), el('span', {}, fmtPct(meta.pos.pct)));
    if (onDevice) metaLine.push(el('span', { class: 'badge' }, icon(ICONS.phone), 'op telefoon'));
    else if (entry.size) metaLine.push(el('span', {}, fmtSize(entry.size)));

    return el('div', { class: 'book' + (canRead ? '' : ' unavailable'), role: 'button', tabindex: 0, onclick: () => tapBook({ ...entry, ...(meta || {}), id: entry.id, name: entry.name || (meta && meta.name) }) },
      coverEl(meta, title),
      el('div', { class: 'info' },
        el('div', { class: 't' }, title),
        meta && meta.author ? el('div', { class: 'a' }, meta.author) : null,
        el('div', { class: 'meta' }, metaLine)),
      act);
  }

  function emptyState(title, text, btnLabel, onclick) {
    return el('div', { class: 'empty' }, el('h3', {}, title), el('p', {}, text), btnLabel ? el('button', { class: 'btn', onclick }, btnLabel) : null);
  }

  async function renderDrive() {
    const state = $('#drive-state'), list = $('#drive-list'), crumbs = $('#drive-crumbs');
    state.innerHTML = ''; list.innerHTML = ''; crumbs.innerHTML = '';

    if (!Drive.clientId()) {
      state.append(emptyState('Koppel je Google Drive', 'Stel eenmalig je Google Client-ID in. Daarna verschijnen je EPUB-boeken hier automatisch.', 'Naar instellingen', openSettings));
      return;
    }
    if (!Drive.wasConnected() && !folder) {
      state.append(emptyState('Verbind met Google Drive', 'Bladwijzer leest de boeken uit jouw boekenmap. Er wordt niets gewijzigd in je Drive.', 'Verbind met Google Drive', connectThen(() => openFolderPicker())));
      return;
    }
    if (!folder) {
      state.append(emptyState('Kies je boekenmap', 'Wijs de map in Google Drive aan waar je EPUB-boeken staan.', 'Boekenmap kiezen', connectThen(() => openFolderPicker())));
      return;
    }

    // kruimelpad
    driveStack.forEach((f, i) => {
      if (i) crumbs.append(el('span', { class: 'sep' }, '›'));
      crumbs.append(el('button', { onclick: () => { driveStack = driveStack.slice(0, i + 1); renderDrive(); } }, f.name));
    });

    const cur = driveStack[driveStack.length - 1];
    const cacheKey = 'bw.list.' + cur.id;
    let files = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    let stale = true;

    if (online() && Drive.token()) {
      if (!files) list.append(el('div', { class: 'empty' }, el('div', { class: 'spinner', style: 'margin:auto' })));
      try {
        files = await Drive.list(cur.id);
        localStorage.setItem(cacheKey, JSON.stringify(files));
        stale = false;
      } catch (e) {
        if (!files) { list.innerHTML = ''; state.append(emptyState('Kon de map niet lezen', e.message, e.needAuth ? 'Opnieuw verbinden' : 'Opnieuw proberen', e.needAuth ? connectThen(renderDrive) : renderDrive)); return; }
      }
    }
    if (stale && online() && !Drive.token()) {
      state.append(el('div', { class: 'muted small', style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px' },
        el('span', {}, files ? 'Lijst van je vorige bezoek.' : 'Verbind om je boeken te zien.'),
        el('button', { class: 'btn ghost', style: 'padding:6px 14px', onclick: connectThen(renderDrive) }, 'Verbinden')));
    }
    list.innerHTML = '';
    if (!files) { if (!online()) state.append(emptyState('Offline', 'Deze map is nog niet eerder geladen. Je gedownloade boeken vind je onder "Op telefoon".')); return; }

    const metas = new Map((await Store.allBooks()).map(b => [b.id, b]));
    const folders = files.filter(f => f.isFolder), books = files.filter(f => !f.isFolder);
    folders.forEach(f => list.append(el('button', { class: 'folder', onclick: () => { driveStack.push({ id: f.id, name: f.name }); renderDrive(); } }, icon(ICONS.folder), f.name)));
    books.forEach(f => list.append(bookRow({ ...f, source: 'drive' }, metas.get(f.id))));
    if (!folders.length && !books.length) list.append(emptyState('Geen boeken gevonden', 'Er staan (nog) geen .epub-bestanden in deze map.'));
  }

  async function renderDevice() {
    const list = $('#device-list'); list.innerHTML = '';
    const books = (await Store.allBooks()).filter(b => deviceIds.has(b.id));
    books.sort((a, b) => (b.lastRead || 0) - (a.lastRead || 0) || (a.title || a.name).localeCompare(b.title || b.name));
    if (!books.length) list.append(emptyState('Nog niets op je telefoon', 'Tik in de Drive-lijst op het wolkje om een boek te downloaden. Dan kun je het ook offline lezen.'));
    books.forEach(b => list.append(bookRow(b, b, { menu: true })));
    const total = books.reduce((s, b) => s + (b.size || 0), 0);
    $('#device-info').textContent = books.length ? `${books.length} boek${books.length > 1 ? 'en' : ''} · ${fmtSize(total)}` : '';
  }

  /* Verbinden moet direct in de tik gebeuren (pop-up). */
  function connectThen(after) {
    return () => {
      if (!online()) return toast('Je bent offline');
      if (Drive.token()) return after();
      Drive.connect().then(after).catch(e => toast(e.message));
    };
  }

  function tapBook(entry) {
    if (!deviceIds.has(entry.id)) {
      if (!online()) return toast('Dit boek staat niet op je telefoon. Download het als je weer online bent.');
      if (!Drive.token()) return Drive.connect().then(() => openBook(entry)).catch(e => toast(e.message));
    }
    openBook(entry);
  }

  /* ---------- downloaden / verwijderen ---------- */
  async function downloadBook(entry) {
    if (downloading.has(entry.id)) return;
    if (!Drive.token()) return Drive.connect().then(() => downloadBook(entry)).catch(e => toast(e.message));
    downloading.set(entry.id, 0); refreshLists();
    let last = 0;
    try {
      const blob = await Drive.download(entry.id, entry.size, p => {
        downloading.set(entry.id, p);
        if (Date.now() - last > 250) { last = Date.now(); refreshLists(); }
      });
      await Store.putFile(entry.id, blob);
      const meta = await extractMeta(blob).catch(() => ({}));
      await Store.updateBook(entry.id, { name: entry.name, size: blob.size, modifiedTime: entry.modifiedTime, source: 'drive', downloadedAt: Date.now(), ...meta });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      toast('Op je telefoon gezet — ook offline te lezen');
    } catch (e) {
      toast('Downloaden mislukt: ' + e.message);
    } finally {
      downloading.delete(entry.id);
      renderLibrary();
    }
  }
  let refreshQueued = false;
  function refreshLists() {
    if (refreshQueued) return; refreshQueued = true;
    requestAnimationFrame(async () => {
      refreshQueued = false;
      // alleen de voortgangslabels bijwerken zou netter zijn; lijsten zijn klein genoeg
      if (currentTab === 'drive') {
        const cur = driveStack[driveStack.length - 1]; if (!cur) return;
        const files = JSON.parse(localStorage.getItem('bw.list.' + cur.id) || '[]');
        const metas = new Map((await Store.allBooks()).map(b => [b.id, b]));
        const list = $('#drive-list'); list.innerHTML = '';
        files.filter(f => f.isFolder).forEach(f => list.append(el('button', { class: 'folder', onclick: () => { driveStack.push({ id: f.id, name: f.name }); renderDrive(); } }, icon(ICONS.folder), f.name)));
        files.filter(f => !f.isFolder).forEach(f => list.append(bookRow({ ...f, source: 'drive' }, metas.get(f.id))));
      }
    });
  }

  async function removeFromDevice(entry) {
    await Store.deleteFile(entry.id);
    if (entry.source === 'local') { await Store.putBook({ id: entry.id, deleted: true }); }
    toast('Van je telefoon verwijderd' + (entry.source === 'drive' ? ' (staat nog in Drive)' : ''));
    renderLibrary();
  }

  function bookMenu(entry, meta) {
    const d = $('#dlg-book'), acts = $('#bm-actions');
    const title = (meta && meta.title) || cleanName(entry.name);
    $('#bm-title').textContent = title;
    $('#bm-sub').textContent = [meta && meta.author, deviceIds.has(entry.id) ? 'op telefoon' : 'in Drive', entry.size || (meta && meta.size) ? fmtSize(entry.size || meta.size) : ''].filter(Boolean).join(' · ');
    acts.innerHTML = '';
    const add = (label, fn, cls) => acts.append(el('button', { class: cls, onclick: () => { d.close(); fn(); } }, label));
    add('Lezen', () => tapBook({ ...entry, ...(meta || {}) }));
    if (!deviceIds.has(entry.id) && (entry.source || (meta && meta.source)) === 'drive') add('Downloaden naar telefoon', () => downloadBook(entry));
    if (meta && meta.pos) add('Leespositie wissen (opnieuw beginnen)', async () => { localStorage.removeItem(posKey(entry.id)); await Store.updateBook(entry.id, { pos: null, lastRead: null }); renderLibrary(); });
    if (deviceIds.has(entry.id)) add('Verwijderen van telefoon', () => removeFromDevice({ ...entry, source: (meta && meta.source) || entry.source }), 'danger');
    add('Annuleren', () => {});
    d.showModal();
  }

  /* ---------- EPUB van telefoon importeren ---------- */
  $('#import-file').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    for (const f of files) {
      const id = 'local:' + f.name + ':' + f.size;
      await Store.putFile(id, f);
      const meta = await extractMeta(f).catch(() => ({}));
      await Store.updateBook(id, { name: f.name, size: f.size, source: 'local', deleted: false, downloadedAt: Date.now(), ...meta });
    }
    e.target.value = '';
    if (files.length) toast(files.length === 1 ? 'Boek toegevoegd' : files.length + ' boeken toegevoegd');
    renderLibrary();
  });

  /* Titel, auteur en omslag uit een EPUB halen. */
  async function extractMeta(blob) {
    const book = ePub(await blob.arrayBuffer());
    try {
      await book.ready;
      const md = await book.loaded.metadata;
      const out = { title: (md.title || '').trim() || undefined, author: (md.creator || '').trim() || undefined };
      try { const url = await book.coverUrl(); if (url) out.cover = await thumb(url); } catch {}
      return out;
    } finally { book.destroy(); }
  }
  function thumb(url) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const w = 180, h = Math.round(w * img.naturalHeight / img.naturalWidth) || 270;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => resolve(undefined);
      img.src = url;
    });
  }

  /* ---------- tabs ---------- */
  function setTab(t) {
    currentTab = t; localStorage.setItem('bw.tab', t);
    $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    $('#tab-drive').hidden = t !== 'drive'; $('#tab-device').hidden = t !== 'device';
    renderLibrary();
  }
  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

  /* ---------- instellingen-dialoog ---------- */
  async function openSettings() {
    const d = $('#dlg-settings');
    $('#set-clientid').value = localStorage.getItem('bw.clientId') || '';
    $('#set-drive-status').textContent = !Drive.clientId() ? 'Nog geen Client-ID ingesteld.'
      : (Drive.wasConnected() ? 'Verbonden' : 'Niet verbonden') + (folder ? ` · boekenmap: “${folder.name}”` : ' · nog geen boekenmap gekozen');
    $('#btn-disconnect').hidden = !Drive.wasConnected();
    let st = '';
    if (navigator.storage && navigator.storage.estimate) {
      const { usage, quota } = await navigator.storage.estimate();
      st = `In gebruik: ${fmtSize(usage || 0)} van ongeveer ${fmtSize(quota || 0)} beschikbaar.`;
    }
    $('#set-storage').textContent = st;
    d.showModal();
  }
  $('#btn-app-settings').addEventListener('click', openSettings);
  $('#btn-save-clientid').addEventListener('click', () => {
    const v = $('#set-clientid').value.trim();
    if (v && !/\.apps\.googleusercontent\.com$/.test(v)) return toast('Dat lijkt geen geldige Client-ID (eindigt op .apps.googleusercontent.com)');
    if (v) localStorage.setItem('bw.clientId', v); else localStorage.removeItem('bw.clientId');
    Drive.loadGis().catch(() => {});
    toast('Opgeslagen'); $('#dlg-settings').close(); renderLibrary();
  });
  $('#btn-pick-folder').addEventListener('click', () => { $('#dlg-settings').close(); connectThen(openFolderPicker)(); });
  $('#btn-disconnect').addEventListener('click', () => { Drive.disconnect(); toast('Afgemeld bij Google'); $('#dlg-settings').close(); renderLibrary(); });

  /* ---------- boekenmap kiezen ---------- */
  let fpStack = [];
  function openFolderPicker() {
    fpStack = [{ id: 'root', name: 'Mijn Drive' }];
    $('#dlg-folder').showModal();
    renderFolderPicker();
  }
  async function renderFolderPicker() {
    const ul = $('#fp-list'), cr = $('#fp-crumbs');
    cr.innerHTML = ''; ul.innerHTML = '<li class="muted">Laden…</li>';
    fpStack.forEach((f, i) => {
      if (i) cr.append(el('span', { class: 'sep' }, '›'));
      cr.append(el('button', { onclick: () => { fpStack = fpStack.slice(0, i + 1); renderFolderPicker(); } }, f.name));
    });
    try {
      const fs = await Drive.list(fpStack[fpStack.length - 1].id, { foldersOnly: true });
      ul.innerHTML = '';
      if (!fs.length) ul.append(el('li', { class: 'muted' }, 'Geen submappen. Kies deze map of ga terug.'));
      fs.forEach(f => ul.append(el('li', {}, el('button', { onclick: () => { fpStack.push({ id: f.id, name: f.name }); renderFolderPicker(); } }, icon(ICONS.folder), f.name))));
    } catch (e) { ul.innerHTML = ''; ul.append(el('li', { class: 'muted' }, e.message)); }
  }
  function chooseFolder(f) {
    folder = f; driveStack = [f];
    localStorage.setItem('bw.folder', JSON.stringify(f));
    $('#dlg-folder').close(); setTab('drive');
    toast('Boekenmap: ' + f.name);
  }
  $('#fp-choose').addEventListener('click', () => chooseFolder(fpStack[fpStack.length - 1]));
  $('#fp-cancel').addEventListener('click', () => $('#dlg-folder').close());
  $('#fp-link-use').addEventListener('click', async () => {
    const id = Drive.folderIdFromLink($('#fp-link').value);
    if (!id) return toast('Geen maplink herkend');
    try { chooseFolder({ id, name: await Drive.folderName(id) }); } catch (e) { toast(e.message); }
  });

  /* =====================================================================
     LEZER
     ===================================================================== */
  const R = { book: null, rendition: null, id: null, entry: null, loc: null, tocFlat: [], locationsReady: false, wake: null, saveTimer: null,
    place: null, moving: 0, scrolled: false };

  let openSeq = 0;
  async function openBook(entry) {
    const id = entry.id, seq = ++openSeq, live = () => seq === openSeq;   // sneller gesloten of iets anders geopend: stoppen
    R.id = id; R.entry = entry; R.locationsReady = false;
    $('#library').hidden = true; $('#reader').hidden = false;
    $('#reader').classList.remove('ui');
    $('#r-loading').hidden = false; $('#r-loading-text').textContent = 'Boek openen…';
    $('#r-title').textContent = entry.title || cleanName(entry.name); $('#r-author').textContent = entry.author || '';
    $('#r-download').hidden = deviceIds.has(id) || entry.source !== 'drive';
    $('#st-chapter').textContent = ''; $('#st-progress').textContent = '';
    applyLight(); applyThemeVars();
    if (history.state?.reader !== id) history.pushState({ reader: id }, '');
    requestWake();

    try {
      let blob = await Store.getFile(id);
      if (!blob) {
        $('#r-loading-text').textContent = 'Ophalen uit Google Drive…';
        blob = await Drive.download(id, entry.size, p => ($('#r-loading-text').textContent = `Ophalen uit Google Drive… ${Math.round(p * 100)}%`));
      }
      const meta = (await Store.getBook(id)) || {};
      const quick = JSON.parse(localStorage.getItem(posKey(id)) || 'null');
      if (quick && quick.cfi && (!meta.pos || !meta.pos.t || quick.t > meta.pos.t)) meta.pos = quick;
      R.prevPct = meta.pos && meta.pos.pct;
      const data = await blob.arrayBuffer();
      if (!live()) return; // intussen gesloten
      const book = ePub(data);
      R.book = book;
      const rendition = makeRendition();

      const saved = meta.pos && meta.pos.cfi;
      R.place = saved || null;
      R.restoring = true;   // tijdens terugzetten niets opslaan (tussenstappen zijn niet de echte plek)
      await rendition.display(saved || undefined).catch(() => { if (live()) return rendition.display(); });
      // epub.js rekent de pagina uit vóór onze opmaak (lettergrootte) is toegepast en komt dan
      // soms pagina's te vroeg uit: controleren waar de opgeslagen plek echt staat en daarheen springen
      if (saved && R.rendition === rendition) { await tts.reveal(saved); await new Promise(r => setTimeout(r, 300)); if (R.rendition === rendition) await tts.reveal(saved); }
      if (R.rendition !== rendition) return;
      R.restoring = false;
      if (!saved) capturePlace();
      if (saved && scrollMode()) pinScroll(saved);
      $('#r-loading').hidden = true;

      // metadata, inhoud, omslag
      book.loaded.metadata.then(md => {
        const title = (md.title || '').trim(), author = (md.creator || '').trim();
        if (title) $('#r-title').textContent = title;
        $('#r-author').textContent = author;
        const patch = { name: entry.name || meta.name, source: entry.source || meta.source || 'drive', size: entry.size || meta.size || blob.size };
        if (title) patch.title = title; if (author) patch.author = author;
        Store.updateBook(id, patch);
      });
      if (!meta.cover) book.coverUrl().then(u => u && thumb(u)).then(c => c && Store.updateBook(id, { cover: c })).catch(() => {});
      book.loaded.navigation.then(nav => buildToc(nav.toc));

      // paginalocaties voor percentage en schuifbalk
      const cached = await Store.get('loc2:' + id);
      await book.ready;
      if (R.book !== book) return;
      if (cached) book.locations.load(cached);
      else { await book.locations.generate(400); if (R.book !== book) return; Store.set('loc2:' + id, book.locations.save()); }
      R.locationsReady = true;
      if (R.loc) onRelocated(R.loc);
    } catch (e) {
      if (!live()) return;
      console.error(e);
      R.restoring = false;
      { toast('Kon dit boek niet openen: ' + (e.message || e)); closeReader(true); }
    }
  }

  /* Weergave: bladeren (pagina's) of scrollen (doorlopende tekst). */
  const scrollMode = () => settings.flow === 'scroll';
  function makeRendition() {
    const opts = scrollMode()
      ? { width: '100%', height: '100%', flow: 'scrolled', manager: 'continuous', allowScriptedContent: false }
      : { width: '100%', height: '100%', flow: 'paginated', spread: 'none', allowScriptedContent: false };
    const rendition = R.book.renderTo('viewer', opts);
    R.rendition = rendition; R.moving = 0; R.scrolled = false;
    $('#reader').classList.toggle('scroll', scrollMode());
    rendition.hooks.content.register(c => styleContents(c));
    rendition.on('relocated', loc => { if (rendition === R.rendition) onRelocated(loc); });
    // ander schermformaat (draaien, balken van de telefoon): terug naar de leesplek
    rendition.on('resized', () => { clearTimeout(R.resizeTimer); R.resizeTimer = setTimeout(() => { if (rendition === R.rendition) keepPlace(true); }, 150); });
    return rendition;
  }
  /* CFI van het eerste woord dat nu linksboven op het scherm staat. */
  function firstVisibleCfi() {
    if (!R.rendition) return null;
    const vr = $('#viewer').getBoundingClientRect();
    for (const c of R.rendition.getContents()) {
      const doc = c.document, frame = doc && doc.defaultView && doc.defaultView.frameElement;
      if (!frame) continue;
      const fr = frame.getBoundingClientRect();
      if (fr.right < vr.left || fr.left > vr.right || fr.bottom < vr.top || fr.top > vr.bottom) continue;
      const x0 = Math.max(vr.left, fr.left) - fr.left, y0 = Math.max(vr.top, fr.top) - fr.top;
      for (let dy = 4; dy < Math.min(400, vr.height); dy += 10) {
        for (const dx of [4, 30, 80]) {
          let node = null, off = 0;
          if (doc.caretPositionFromPoint) { const p = doc.caretPositionFromPoint(x0 + dx, y0 + dy); if (p) { node = p.offsetNode; off = p.offset; } }
          else if (doc.caretRangeFromPoint) { const r = doc.caretRangeFromPoint(x0 + dx, y0 + dy); if (r) { node = r.startContainer; off = r.startOffset; } }
          if (!node || node.nodeType !== 3 || !node.nodeValue.trim()) continue;
          // ook echt op dit scherm (niet een kolom ernaast)?
          const range = doc.createRange();
          const onScreen = o => {
            range.setStart(node, o); range.setEnd(node, o + 1);
            const rc = range.getBoundingClientRect(), x = fr.left + rc.left;
            return x >= vr.left - 6 && x < vr.right && fr.top + rc.top >= vr.top - 6;
          };
          off = Math.min(off, node.nodeValue.length - 1);
          if (!onScreen(off)) continue;
          // de browser kan een paar letters te ver mikken: terug naar de eerste letter van het scherm
          for (let n = 0; n < 12 && off > 0 && onScreen(off - 1); n++) off--;
          onScreen(off);
          try { return c.cfiFromRange(range); } catch { return null; }
        }
      }
    }
    return null;
  }
  /* Scrollweergave: epub.js laadt na het springen nog stukken tekst bij (ook erboven), waardoor de
     tekst kan verschuiven. Daarom de plek een paar seconden bovenaan vasthouden, tot je zelf scrolt. */
  let pinTimer = null;
  function stopPin() { clearInterval(pinTimer); pinTimer = null; }
  function pinScroll(cfi, ms = 3500) {
    stopPin();
    if (!cfi || !scrollMode()) return;
    const end = Date.now() + ms;
    const tick = () => {
      if (Date.now() > end || !scrollMode() || !R.rendition) return stopPin();
      const v = tts.where(cfi), c = scroller();
      if (v && c && Math.abs(v.top) > 6) c.scrollTop += v.top;
    };
    tick(); pinTimer = setInterval(tick, 150);
  }
  function scroller() { const m = R.rendition && R.rendition.manager; return m && m.container; }
  async function switchFlow() {
    if (!R.book || !R.rendition) return;
    const place = R.place || (R.loc && R.loc.start.cfi);
    try { R.rendition.destroy(); } catch {}
    $('#viewer').innerHTML = '';
    makeRendition();
    await go(place);
    if (scrollMode()) pinScroll(place); else await tts.reveal(place);
    hud(ICONS.text, scrollMode() ? 'Scrollen' : 'Bladeren');
  }

  function closeReader(fromCode) {
    openSeq++;
    stopPin(); stopFling();
    flushSave();
    tts.reset();
    clearTimeout(R.scrollTimer); clearTimeout(R.resizeTimer); clearTimeout(relayoutTimer);
    if (R.book) { try { R.book.destroy(); } catch {} }
    Object.assign(R, { book: null, rendition: null, id: null, entry: null, loc: null, locationsReady: false, place: null, moving: 0, scrolled: false, restoring: false });
    $('#viewer').innerHTML = '';
    closeSheets(); $('#toc').hidden = true;
    $('#reader').hidden = true; $('#library').hidden = false;
    releaseWake();
    document.querySelector('meta[name=theme-color]').content = '#2b2118';
    if (fromCode && history.state?.reader) history.back();
    renderLibrary();
  }
  window.addEventListener('popstate', () => { if (!$('#reader').hidden) closeReader(false); });
  $('#r-back').addEventListener('click', () => history.state?.reader ? history.back() : closeReader(false));
  $('#r-download').addEventListener('click', () => { const e = R.entry; $('#r-download').hidden = true; downloadBook(e); });

  /* Naar een plek springen en daarna de voortgang zeker bijwerken (epub.js meldt dat niet altijd). */
  function go(target) {
    if (!R.rendition) return;
    const rend = R.rendition;
    return rend.display(target).then(() => Promise.resolve(rend.currentLocation())).then(l => {
      if (rend === R.rendition && l && l.start) onRelocated(l);
    }).catch(() => {});
  }

  function showProgress() { onRelocated(R.loc); }
  function onRelocated(loc) {
    R.loc = loc;
    const start = loc.start;
    const chapter = chapterFor(start.href);
    let pct = null;
    if (R.locationsReady && R.book) pct = R.book.locations.percentageFromCfi(start.cfi);
    const pg = start.displayed ? `${start.displayed.page}/${start.displayed.total}` : '';
    $('#st-chapter').textContent = chapter;
    $('#st-progress').textContent = [pg, pct != null ? fmtPct(pct) : ''].filter(Boolean).join('  ·  ');
    $('#r-chapter').textContent = chapter;
    $('#r-pct').textContent = pct != null ? fmtPct(pct) : '…';
    $('#r-slider').disabled = pct == null;
    if (pct != null && !sliderDragging) $('#r-slider').value = Math.round(pct * 1000);
    tts.refresh();
    keepPlace(false);
  }

  /* ---------- leesplek ----------
     Er is één leesplek (R.place), voor lezen én luisteren. Die verandert alleen als de lezer zelf
     bladert (move/scrolled) of als het voorlezen verdergaat (savePlace). Verschuift de tekst om een
     andere reden, dan gaat het scherm terug naar de plek, en niet andersom. */
  function savePlace(cfi) {
    if (!cfi || !R.id || !R.book) return;
    R.place = cfi;
    let pct = null, chapter = '';
    try { if (R.locationsReady) pct = R.book.locations.percentageFromCfi(cfi); } catch {}
    try { const sec = R.book.spine.get(new ePub.CFI(cfi).spinePos); if (sec) chapter = chapterFor(sec.href); } catch {}
    if (pct != null) R.prevPct = pct;
    queueSave({ cfi, pct: pct != null ? pct : R.prevPct || 0, chapter });
  }
  function capturePlace() {
    if (R.restoring || !R.rendition) return;
    const cfi = firstVisibleCfi() || (!R.place && R.loc && R.loc.start.cfi);
    if (cfi) savePlace(cfi);
  }
  /* De lezer gaat zelf ergens heen: daarna is dat de leesplek. */
  async function move(fn) {
    if (!R.rendition || R.restoring) return;
    const rend = R.rendition;
    tts.userNav(); stopPin();
    R.moving++;
    // epub.js meldt zich soms pas na een seconde; de pagina staat er dan allang
    setTimeout(() => { if (rend === R.rendition && R.moving && !scrollMode()) capturePlace(); }, 80);
    try { await fn(); } catch {}
    if (rend !== R.rendition) return;
    R.moving--;
    if (!R.moving) { capturePlace(); if (R.loc) showProgress(); }
  }
  /* n pagina's vooruit (of terug) in één sprong, binnen het huidige hoofdstuk */
  function turnPages(n) {
    const rend = R.rendition, m = rend && rend.manager;
    if (!m || !m.layout || !m.scrollBy || !m.container) return n > 0 ? rend && rend.next() : rend && rend.prev();
    const max = m.container.scrollWidth - m.layout.delta;
    const to = clamp(m.container.scrollLeft + n * m.layout.delta, 0, Math.max(0, max));
    m.scrollBy(to - m.container.scrollLeft, 0, true);
    return Promise.resolve(rend.reportLocation()).then(() => Promise.resolve(rend.currentLocation())).then(l => { if (rend === R.rendition && l && l.start) onRelocated(l); });
  }
  const nextPage = () => move(() => R.rendition.next());
  const sectionNow = () => { const v = R.rendition && R.rendition.manager && R.rendition.manager.views; const f = v && v.first && v.first(); return f && f.section ? f.section.index : -1; };
  const prevPage = () => move(async () => {
    const before = sectionNow();
    await R.rendition.prev();
    // Naar het vorige hoofdstuk: epub.js zoekt de laatste pagina vóór onze lettergrootte is toegepast
    // en komt dan midden in het hoofdstuk uit. Daarom zelf naar de echte laatste pagina.
    if (!scrollMode() && sectionNow() < before) await turnPages(9999);
  });
  const jump = target => move(async () => { await go(target); if (/^epubcfi/.test(target)) await tts.reveal(target); });
  /* Scrollweergave: opslaan zodra het scrollen even stilstaat. */
  function scrolled() {
    R.scrolled = true;
    clearTimeout(R.scrollTimer); R.scrollTimer = setTimeout(settleScroll, 200);
  }
  function settleScroll() {
    clearTimeout(R.scrollTimer);
    if (R.scrolled) { R.scrolled = false; capturePlace(); }
  }
  let keeping = false;
  async function keepPlace(force) {
    if (keeping || !R.place || R.restoring || R.moving || R.scrolled || document.hidden || (g && g.type === 'scroll')) return;
    if (tts.playing && !force) return;          // het voorlezen bladert zelf mee
    if (scrollMode()) { if (force) pinScroll(R.place, 1500); return; }
    const v = tts.where(R.place);
    if (v && v.frac > 0) return;
    keeping = true;
    try { await tts.reveal(R.place); } finally { keeping = false; }
  }
  /* Leespositie: meteen (synchroon) in localStorage, zodat hij een plotseling afsluiten overleeft;
     de database volgt kort daarna. Bij openen telt de nieuwste van de twee. */
  function queueSave(pos) {
    pos.t = Date.now();
    try { localStorage.setItem(posKey(R.id), JSON.stringify(pos)); } catch {}
    R.pendingPos = pos;
    clearTimeout(R.saveTimer); R.saveTimer = setTimeout(flushSave, 700);
  }
  function flushSave() {
    // net gebladerd of nog aan het scrollen: eerst vastleggen wat er nu op het scherm staat
    if (R.scrolled) settleScroll();
    else if (R.moving && R.id) capturePlace();
    clearTimeout(R.saveTimer);
    const p = R.pendingPos && R.id ? Store.updateBook(R.id, { pos: R.pendingPos, lastRead: Date.now() }) : Promise.resolve();
    R.pendingPos = null;
    return p.catch(() => {});
  }

  /* ---------- app afsluiten ---------- */
  // Draait de web-app binnen de Android-app? (die start met ?bron=android)
  if (new URLSearchParams(location.search).get('bron') === 'android') sessionStorage.setItem('bw.android', '1');
  const inAndroidApp = sessionStorage.getItem('bw.android') === '1';

  async function quitApp() {
    const saved = flushSave();    // leespositie eerst veilig opslaan
    tts.stop({ silent: true });
    await Promise.race([saved, new Promise(r => setTimeout(r, 800))]);
    releaseWake();
    // de Android-app vangt deze link op en sluit zichzelf af
    location.href = 'intent://close#Intent;scheme=bladwijzer;package=nl.twcinterim.bladwijzer;end';
  }
  // Alleen in de Android-app kan de app zichzelf sluiten; elders de knop verbergen
  $$('.quit-btn').forEach(b => { b.hidden = !inAndroidApp; b.addEventListener('click', quitApp); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushSave(); else if (!$('#reader').hidden) { requestWake(); keepPlace(false); }
  });
  window.addEventListener('pagehide', flushSave);

  /* ---------- inhoudsopgave ---------- */
  function buildToc(toc) {
    const ol = $('#toc-list'); ol.innerHTML = ''; R.tocFlat = [];
    const walk = (items, depth) => items.forEach(it => {
      const href = it.href;
      const sec = R.book.spine.get(href.split('#')[0]);
      R.tocFlat.push({ label: it.label.trim(), href, path: href.split('#')[0], spine: sec ? sec.index : -1 });
      ol.append(el('li', {}, el('button', { class: depth === 1 ? 'sub' : depth > 1 ? 'sub2' : '', 'data-href': href, onclick: () => { jump(href); $('#toc').hidden = true; hideUi(); } }, it.label.trim())));
      if (it.subitems && it.subitems.length) walk(it.subitems, depth + 1);
    });
    walk(toc, 0);
    if (R.loc) onRelocated(R.loc);
  }
  function chapterFor(href) {
    if (!R.tocFlat.length || !R.book) return '';
    const sec = R.book.spine.get(href); const idx = sec ? sec.index : -1;
    let best = null;
    for (const t of R.tocFlat) if (t.spine > -1 && t.spine <= idx && (!best || t.spine >= best.spine)) best = t;
    return best ? best.label : '';
  }
  $('#r-open-toc').addEventListener('click', () => {
    closeSheets(); $('#toc').hidden = false;
    const cur = chapterFor(R.loc && R.loc.start.href);
    $$('#toc-list button').forEach(b => { b.classList.toggle('cur', b.textContent === cur); if (b.textContent === cur) b.scrollIntoView({ block: 'center' }); });
  });
  $('#toc-close').addEventListener('click', () => ($('#toc').hidden = true));

  /* ---------- schuifbalk ---------- */
  let sliderDragging = false;
  const slider = $('#r-slider');
  slider.addEventListener('input', () => { sliderDragging = true; $('#r-pct').textContent = fmtPct(slider.value / 1000); });
  slider.addEventListener('change', () => {
    sliderDragging = false;
    if (R.locationsReady) jump(R.book.locations.cfiFromPercentage(slider.value / 1000));
  });

  /* ---------- opmaak toepassen ---------- */
  function readerCss() {
    const th = THEMES[settings.theme] || THEMES.sepia;
    const ff = settings.font !== 'orig' ? `font-family: ${FONTS[settings.font]} !important;` : '';
    return `
      html, body { background: ${th.bg} !important; color: ${th.fg} !important; }
      body { font-size: ${settings.fontSize}px !important; -webkit-text-size-adjust: none; }
      body * { line-height: ${settings.lineHeight} !important; color: inherit !important; background-color: transparent !important; ${ff} }
      p, li, blockquote, div { text-align: ${settings.align} !important; hyphens: auto; -webkit-hyphens: auto; }
      h1, h2, h3, h4, h5, h6 { text-align: center; line-height: 1.25 !important; }
      a, a * { color: ${th.link} !important; }
      ::highlight(bw-tts) { background-color: ${settings.theme === 'night' || settings.theme === 'black' ? 'rgba(240,194,123,.30)' : 'rgba(240,170,40,.38)'}; color: inherit; }
      img, svg, image { max-width: 100% !important; ${settings.theme === 'night' || settings.theme === 'black' ? 'opacity:.85;' : ''} }
    `;
  }
  function styleContents(contents) {
    const doc = contents.document;
    let st = doc.getElementById('bw-style');
    if (!st) { st = doc.createElement('style'); st.id = 'bw-style'; doc.head.appendChild(st); }
    st.textContent = readerCss();
  }
  function applyThemeVars() {
    const th = THEMES[settings.theme] || THEMES.sepia;
    const r = $('#reader');
    r.style.setProperty('--r-bg', th.bg); r.style.setProperty('--r-fg', th.fg);
    r.style.setProperty('--r-margin', settings.margin + 'px');
    document.querySelector('meta[name=theme-color]').content = th.bg;
  }
  function applyLight() {
    $('#dim').style.opacity = ((100 - settings.brightness) / 100 * 0.92).toFixed(3);
    $('#warm').style.opacity = (settings.warmth / 100).toFixed(3);
  }
  let relayoutTimer;
  function applyReader(layoutChanged) {
    applyThemeVars();
    if (!R.rendition) return;
    R.rendition.getContents().forEach(styleContents);
    if (layoutChanged) {
      clearTimeout(relayoutTimer);
      relayoutTimer = setTimeout(async () => {
        if (!R.rendition) return;
        const place = R.place || (R.loc && R.loc.start.cfi);
        // epub.js bladert na resize zelf naar een plek; geef hem meteen de juiste mee
        R.rendition.resize(undefined, undefined, place || undefined);
        if (!place) return;
        await go(place);
        if (scrollMode()) pinScroll(place); else await tts.reveal(place);
      }, 120);
    }
  }

  function setSetting(key, val) {
    settings[key] = val; saveSettings(); syncControls();
    if (key === 'brightness' || key === 'warmth') return applyLight();
    if (key === 'keepAwake') return val ? requestWake() : releaseWake();
    if (key === 'flow') return switchFlow();
    applyReader(['fontSize', 'lineHeight', 'margin', 'font'].includes(key));
  }
  function syncControls() {
    for (const k of ['fontSize', 'lineHeight', 'margin', 'brightness', 'warmth']) { const i = $('#set-' + k); if (i) i.value = settings[k]; }
    $('#out-fontSize').textContent = settings.fontSize;
    $('#out-lineHeight').textContent = Number(settings.lineHeight).toFixed(2).replace('.', ',');
    $('#out-margin').textContent = settings.margin;
    $('#out-brightness').textContent = settings.brightness + '%';
    $('#out-warmth').textContent = settings.warmth ? settings.warmth + '%' : 'uit';
    $('#set-keepAwake').checked = !!settings.keepAwake;
    $$('[data-setting]').forEach(g => g.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(settings[g.dataset.setting]) === b.dataset.val)));
  }
  ['fontSize', 'lineHeight', 'margin', 'brightness', 'warmth'].forEach(k => {
    const i = $('#set-' + k); if (!i) return;
    i.addEventListener('input', () => {
      if (k === 'brightness' || k === 'warmth') return setSetting(k, Number(i.value));
      settings[k] = Number(i.value); syncControls(); // live tonen, toepassen bij loslaten
    });
    i.addEventListener('change', () => setSetting(k, Number(i.value)));
  });
  $$('.step').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.step, [step, min, max] = STEPS[k];
    setSetting(k, Math.round(clamp(Number(settings[k]) + step * Number(b.dataset.dir), min, max) * 100) / 100);
  }));
  $$('[data-setting] button').forEach(b => b.addEventListener('click', () => setSetting(b.parentElement.dataset.setting, b.dataset.val)));
  $('#set-keepAwake').addEventListener('change', e => setSetting('keepAwake', e.target.checked));

  /* ---------- balken en panelen ---------- */
  const uiShown = () => $('#reader').classList.contains('ui');
  function showUi() { $('#reader').classList.add('ui'); if (tts.active) tts.expandBar(); }
  function hideUi() { $('#reader').classList.remove('ui'); closeSheets(); }
  function closeSheets() { $('#sheet-format').hidden = true; $('#sheet-light').hidden = true; $('#sheet-tts').hidden = true; }
  function openSheet(id) {
    const s = $(id), was = !s.hidden; closeSheets(); s.hidden = was; syncControls();
  }
  $('#r-open-format').addEventListener('click', () => openSheet('#sheet-format'));
  $('#r-open-light').addEventListener('click', () => openSheet('#sheet-light'));
  $('#r-tts').addEventListener('click', () => { hideUi(); tts.toggle(); });

  /* ---------- voorlezen ---------- */
  const tts = BwTts({
    book: () => R.book,
    rendition: () => R.rendition,
    loc: () => R.loc,
    title: () => $('#r-title').textContent,
    author: () => $('#r-author').textContent,
    goTo: cfi => go(cfi),
    next: () => R.rendition ? R.rendition.next() : Promise.resolve(),
    prev: () => R.rendition ? R.rendition.prev() : Promise.resolve(),
    pageWidth: () => { const m = R.rendition && R.rendition.manager; return (m && m.layout && m.layout.delta) || 0; },
    turn: turnPages,
    scrollMode,
    scrollBy: dy => { const c = scroller(); if (c) c.scrollTop += dy; },
    viewport: () => $('#viewer'),
    place: () => R.place,
    savePlace,
    settings, saveSettings, toast,
    openSheet: id => { showUi(); openSheet(id); },
  });

  /* ---------- gebaren (tikken, vegen, knijpen, helderheid op linkerrand) ---------- */
  const gz = $('#gesture');
  const pts = new Map();
  let g = null; // huidige gebaar
  let hudTimer;
  function hud(svgPath, text) {
    const h = $('#hud'); h.innerHTML = ''; h.append(icon(svgPath), el('span', {}, text)); h.hidden = false;
    clearTimeout(hudTimer); hudTimer = setTimeout(() => (h.hidden = true), 900);
  }
  const dist = () => { const [a, b] = Array.from(pts.values()); return Math.hypot(a.x - b.x, a.y - b.y); };

  /* scrollen met de vinger (alleen in scrollweergave), met uitloop na loslaten */
  let flingRaf = null;
  const stopFling = () => { if (flingRaf) cancelAnimationFrame(flingRaf); flingRaf = null; };
  function fling(v) { // v in px/ms, positief = tekst omhoog
    let last = performance.now();
    const tick = now => {
      const c = scroller(); if (!c) return (flingRaf = null);
      const dt = Math.min(40, now - last); last = now;
      c.scrollTop += v * dt; scrolled();
      v *= Math.pow(0.995, dt);
      flingRaf = Math.abs(v) > 0.03 ? requestAnimationFrame(tick) : null;
    };
    flingRaf = requestAnimationFrame(tick);
  }

  gz.addEventListener('pointerdown', e => {
    stopFling(); stopPin();
    try { gz.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) { g = { type: 'pinch', d0: dist(), f0: settings.fontSize, f: settings.fontSize }; return; }
    if (pts.size === 1) g = { type: 'pending', x0: e.clientX, y0: e.clientY, t0: Date.now(), b0: settings.brightness, edge: e.clientX < Math.max(44, innerWidth * 0.12) };
  });
  gz.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.type === 'pinch' && pts.size === 2) {
      g.f = Math.round(clamp(g.f0 * dist() / g.d0, 12, 40));
      hud(ICONS.text, 'Letters ' + g.f);
      return;
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (g.type === 'pending' && g.edge && Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) g.type = 'bright';
    if (g.type === 'pending' && !g.edge && scrollMode() && scroller() && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
      if (uiShown()) hideUi();
      tts.userNav();
      Object.assign(g, { type: 'scroll', s0: scroller().scrollTop, y0: e.clientY, hist: [] });
    }
    if (g.type === 'scroll') {
      const c = scroller(); if (!c) return;
      c.scrollTop = g.s0 - (e.clientY - g.y0); scrolled();
      g.hist.push({ y: e.clientY, t: performance.now() });
      if (g.hist.length > 6) g.hist.shift();
      return;
    }
    if (g.type === 'bright') {
      const b = Math.round(clamp(g.b0 - dy / (innerHeight * 0.55) * 100, 5, 100));
      if (b !== settings.brightness) { settings.brightness = b; applyLight(); }
      hud(ICONS.sun, b + '%');
    }
  });
  function endPointer(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    if (g.type === 'pinch') {
      if (pts.size === 0) { if (g.f !== settings.fontSize) setSetting('fontSize', g.f); g = null; }
      return;
    }
    if (g.type === 'bright') { saveSettings(); syncControls(); g = null; return; }
    if (g.type === 'scroll') {
      const h = g.hist, now = performance.now();
      g = null;
      if (h.length > 1 && now - h[h.length - 1].t < 80) {
        const a = h[0], b = h[h.length - 1], v = -(b.y - a.y) / Math.max(1, b.t - a.t);
        if (Math.abs(v) > 0.25) fling(clamp(v, -4, 4));
      }
      return;
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0, dt = Date.now() - g.t0;
    g = null;
    if (!R.rendition) return;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2 && dt < 900) {
      if (uiShown()) hideUi();
      return dx < 0 ? nextPage() : prevPage();
    }
    if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      if (!$('#toc').hidden) { $('#toc').hidden = true; return; }
      if (uiShown()) return hideUi();
      const x = e.clientX / innerWidth;
      if (x < 0.3) prevPage();
      else if (x > 0.7) nextPage();
      else showUi();
    }
  }
  gz.addEventListener('pointerup', endPointer);
  gz.addEventListener('pointercancel', e => { pts.delete(e.pointerId); if (!pts.size) g = null; });
  // muiswiel / touchpad (computer)
  gz.addEventListener('wheel', e => {
    if (!R.rendition) return;
    e.preventDefault();
    if (scrollMode()) { const c = scroller(); if (c) { stopFling(); stopPin(); tts.userNav(); c.scrollTop += e.deltaY; scrolled(); } return; }
    if (Math.abs(e.deltaY) < 20 || wheelLock) return;
    wheelLock = true; setTimeout(() => (wheelLock = false), 350);
    e.deltaY > 0 ? nextPage() : prevPage();
  }, { passive: false });
  let wheelLock = false;

  document.addEventListener('keydown', e => {
    if ($('#reader').hidden || !R.rendition || document.querySelector('dialog[open]')) return;
    if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); nextPage(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); prevPage(); }
    else if (e.key === 'Escape') uiShown() ? hideUi() : history.back();
  });

  /* ---------- scherm aan houden ---------- */
  async function requestWake() {
    if (!settings.keepAwake || !('wakeLock' in navigator) || R.wake || $('#reader').hidden) return;
    try { R.wake = await navigator.wakeLock.request('screen'); R.wake.addEventListener('release', () => (R.wake = null)); } catch {}
  }
  function releaseWake() { if (R.wake) { R.wake.release().catch(() => {}); R.wake = null; } }

  /* =====================================================================
     OPSTARTEN
     ===================================================================== */
  window.addEventListener('online', renderLibrary);
  window.addEventListener('offline', renderLibrary);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then(reg => {
        reg.update().catch(() => {});
        // ook bij terugkeren naar de app (zonder volledig afsluiten) op updates controleren
        document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
      })
      .catch(() => {});
    // nieuwe versie actief geworden: één keer herladen, maar nooit midden in een boek
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      if (!$('#reader').hidden) { toast('Nieuwe versie klaar — wordt geladen als je het boek sluit'); return; }
      reloaded = true; location.reload();
    });
  }
  if (Drive.clientId() && online()) Drive.loadGis().catch(() => {});
  syncControls();
  setTab(currentTab);
})();
