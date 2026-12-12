/* Koppeling met Google Drive (alleen-lezen). */
const Drive = (() => {
  /* 'email' is nodig voor voorlezen: de voorleesserver controleert wie er inlogt. */
  const SCOPE = 'https://www.googleapis.com/auth/drive.readonly email';
  const FOLDER = 'application/vnd.google-apps.folder';
  let gisPromise = null;

  const clientId = () =>
    (localStorage.getItem('bw.clientId') || (window.BW_CONFIG && BW_CONFIG.googleClientId) || '').trim();

  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (!gisPromise) {
      gisPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { gisPromise = null; s.remove(); reject(new Error('Google-login kon niet laden (offline?)')); };
        document.head.appendChild(s);
      });
    }
    return gisPromise;
  }

  function token() {
    try {
      const t = JSON.parse(localStorage.getItem('bw.token') || 'null');
      return t && t.exp > Date.now() + 60000 ? t.access : null;
    } catch { return null; }
  }
  /* Bevat het huidige token ook het e-mailadres (nodig voor voorlezen)? */
  function hasEmail() {
    try { return /email/.test((JSON.parse(localStorage.getItem('bw.token') || 'null') || {}).scope || ''); } catch { return false; }
  }
  /* Hoe lang is het token nog geldig (ms)? */
  function tokenLeft() {
    try { const t = JSON.parse(localStorage.getItem('bw.token') || 'null'); return t ? t.exp - Date.now() : 0; } catch { return 0; }
  }
  const wasConnected = () => localStorage.getItem('bw.connected') === '1';
  const gisReady = () => !!(window.google && google.accounts && google.accounts.oauth2);

  /* Moet direct vanuit een tik van de gebruiker worden aangeroepen (anders blokkeert de browser de pop-up). */
  function connect() {
    return new Promise((resolve, reject) => {
      if (!clientId()) return reject(new Error('Stel eerst je Google Client-ID in (Instellingen).'));
      if (!gisReady()) { loadGis().catch(() => {}); return reject(new Error('Google-login wordt nog geladen, tik nogmaals.')); }
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: clientId(),
        scope: SCOPE,
        prompt: wasConnected() ? '' : 'consent',
        callback: r => {
          if (r.error) return reject(new Error(r.error_description || r.error));
          localStorage.setItem('bw.token', JSON.stringify({ access: r.access_token, exp: Date.now() + r.expires_in * 1000, scope: r.scope || '' }));
          localStorage.setItem('bw.connected', '1');
          resolve(r.access_token);
        },
        error_callback: e => reject(new Error(e && e.type === 'popup_closed' ? 'Inloggen afgebroken' : 'Inloggen mislukt')),
      });
      tc.requestAccessToken();
    });
  }

  function disconnect() {
    const t = token();
    if (t && gisReady()) google.accounts.oauth2.revoke(t, () => {});
    localStorage.removeItem('bw.token');
    localStorage.removeItem('bw.connected');
  }

  function authError(msg) { const e = new Error(msg); e.needAuth = true; return e; }

  async function request(path, params = {}) {
    const t = token();
    if (!t) throw authError('Verbind opnieuw met Google Drive');
    const url = new URL('https://www.googleapis.com/drive/v3/' + path);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + t } });
    if (r.status === 401) { localStorage.removeItem('bw.token'); throw authError('Google-sessie verlopen, verbind opnieuw'); }
    if (!r.ok) throw new Error('Google Drive gaf een fout (' + r.status + ')');
    return r;
  }

  const isEpub = f => f.mimeType === 'application/epub+zip' || /\.epub$/i.test(f.name);

  async function list(folderId, { foldersOnly = false } = {}) {
    let out = [], pageToken = '';
    let q = `'${folderId}' in parents and trashed = false`;
    if (foldersOnly) q += ` and mimeType = '${FOLDER}'`;
    do {
      const params = {
        q, pageSize: 1000, orderBy: 'folder,name_natural',
        fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime)',
        supportsAllDrives: true, includeItemsFromAllDrives: true,
      };
      if (pageToken) params.pageToken = pageToken;
      const r = await (await request('files', params)).json();
      out = out.concat(r.files || []);
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out
      .filter(f => f.mimeType === FOLDER || (!foldersOnly && isEpub(f)))
      .map(f => ({ ...f, isFolder: f.mimeType === FOLDER }));
  }

  async function folderName(id) {
    if (id === 'root') return 'Mijn Drive';
    const r = await (await request('files/' + id, { fields: 'id,name', supportsAllDrives: true })).json();
    return r.name;
  }

  /* Bestand ophalen als Blob, met voortgang (0..1). */
  async function download(id, size, onProgress) {
    const r = await request('files/' + id, { alt: 'media', supportsAllDrives: true });
    const total = Number(r.headers.get('content-length')) || Number(size) || 0;
    if (!r.body || !total || !onProgress) return r.blob();
    const reader = r.body.getReader();
    const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      onProgress(Math.min(1, got / total));
    }
    return new Blob(chunks, { type: 'application/epub+zip' });
  }

  function folderIdFromLink(text) {
    const m = String(text).match(/folders\/([\w-]{10,})/) || String(text).match(/[?&]id=([\w-]{10,})/) || String(text).match(/^([\w-]{20,})$/);
    return m ? m[1] : null;
  }

  return { clientId, loadGis, gisReady, token, hasEmail, tokenLeft, wasConnected, connect, disconnect, list, folderName, download, folderIdFromLink };
})();
