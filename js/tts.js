/* Bladwijzer — voorlezen met Google Cloud Text-to-Speech.
 *
 * De tekst wordt per alinea naar de eigen voorleesserver gestuurd (server/tts),
 * die met Google praat. Er staat geen sleutel in de app: de server controleert
 * je Google-login. Gemaakte audio wordt op de telefoon bewaard (IndexedDB),
 * zodat dezelfde alinea nooit twee keer betaald hoeft te worden. Welke zin er
 * klinkt, wordt afgeleid uit de stiltes in de audio (js/speech.js).
 *
 * Gebruik: const tts = BwTts(ctx) — zie app.js voor ctx.
 */
window.BwTts = function (ctx) {
  'use strict';
  const $ = s => document.querySelector(s);
  const BASE = ((window.BW_CONFIG && BW_CONFIG.ttsUrl) || '').replace(/\/+$/, '');
  const LOOKAHEAD_CHARS = 1500;   // zoveel tekst alvast ophalen
  const LOOKAHEAD_MAX = 4;        // maar nooit meer dan zoveel stukken
  const CACHE_MAX = 300 * 1024 * 1024;
  const ENCODING = 'OGG_OPUS';
  const RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
  const SAMPLE = 'Dit is de stem waarmee Bladwijzer je boek voorleest.';

  const audio = new Audio();
  audio.preload = 'auto';
  const S = { active: false, playing: false, loading: false, ptr: null, cur: null, gen: 0, needAuth: false, switching: false, turnAt: null,
    track: null,        // geladen audio: { key, si, from, to, times } (times = begin van elke zin)
    userMoved: false,   // de lezer heeft zelf gebladerd/gescrold sinds de laatste voorgelezen zin
    mark: null,
    pendingNext: false };  // gepauzeerd precies tussen twee alinea's       // na stoppen: CFI van de laatst voorgelezen zin (blijft gemarkeerd)
  const sections = new Map();   // spine-index -> Promise<zin[]>
  const jobs = new Map();       // audio-sleutel -> Promise<{ blob, times }>
  let curUrl = null, puts = 0, hlWin = null, hlAnno = null, sampleAudio = null;

  const enabled = !!BASE && !!window.ePub && !!ePub.CFI;
  const cmp = (a, b) => new ePub.CFI().compare(a, b);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const rate = () => Number(ctx.settings.ttsRate) || 1;
  const fmtRate = r => (Math.round(r * 100) / 100).toString().replace('.', ',') + '×';

  /* =====================================================================
     TEKST IN ZINNEN
     ===================================================================== */
  const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|TD|TH|DT|DD|PRE|FIGCAPTION|CAPTION|SECTION|ARTICLE|ASIDE|HEADER|FOOTER|BODY|TR|UL|OL|DL|TABLE|FIGURE|NAV|ADDRESS|CENTER)$/;
  const SKIP = /^(SCRIPT|STYLE|RT|RP|NOSCRIPT|SUP|TITLE|HEAD)$/; // sup = voetnootnummers
  function locate(parts, off, isEnd) {
    for (const p of parts) {
      const len = p.node.nodeValue.length;
      if (off < p.start + len || (isEnd && off === p.start + len)) return [p.node, Math.max(0, off - p.start)];
    }
    const last = parts[parts.length - 1];
    return [last.node, last.node.nodeValue.length];
  }

  /* Alle zinnen van één hoofdstuk-document, elk met een CFI (vaste plek in het boek). */
  function sentencesOf(doc, cfiBase) {
    const body = doc.body || doc.getElementsByTagName('body')[0] || doc.documentElement;
    if (!body) return [];
    const tag = e => (e.localName || e.tagName || '').toUpperCase();
    const skipped = n => { for (let e = n.parentNode; e && e !== body; e = e.parentNode) if (e.nodeType === 1 && (SKIP.test(tag(e)) || e.getAttribute('aria-hidden') === 'true')) return true; return false; };
    const blockOf = n => { let e = n.parentNode; while (e && e !== body && !(e.nodeType === 1 && BLOCK.test(tag(e)))) e = e.parentNode; return e || body; };

    const out = [];
    let group = null;
    const flush = () => {
      if (!group || !group.text.trim()) { group = null; return; }
      for (const [a, b] of BwSpeech.splitSentences(group.text)) {
        try {
          const range = doc.createRange();
          const [sn, so] = locate(group.parts, a, false), [en, eo] = locate(group.parts, b, true);
          range.setStart(sn, so); range.setEnd(en, eo);
          out.push({ text: group.text.slice(a, b).replace(/\s+/g, ' ').trim(), cfi: new ePub.CFI(range, cfiBase).toString(),
            block: group.block, heading: /^H[1-6]$/.test(tag(group.block)) });
        } catch (e) { /* zin overslaan */ }
      }
      group = null;
    };
    const walker = doc.createTreeWalker(body, 5 /* SHOW_ELEMENT | SHOW_TEXT */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 1) { if (tag(n) === 'BR' && group) group.text += ' '; continue; } // anders plakken woorden aan elkaar
      if (skipped(n)) continue;
      const block = blockOf(n);
      if (!group || group.block !== block) { flush(); group = { block, parts: [], text: '' }; }
      group.parts.push({ node: n, start: group.text.length });
      group.text += n.nodeValue;
    }
    flush();
    out.chunks = BwSpeech.makeChunks(out);
    return out;
  }

  function loadSection(si) {
    if (!sections.has(si)) {
      const book = ctx.book(), sec = book && book.spine.get(si);
      if (!sec || sec.linear === false) return Promise.resolve([]);
      const p = Promise.resolve(book.load(sec.url)).then(doc => {
        if (typeof doc === 'string') doc = new DOMParser().parseFromString(doc, 'application/xhtml+xml');
        return sentencesOf(doc, sec.cfiBase);
      });
      sections.set(si, p);
      p.catch(() => sections.delete(si));
      if (sections.size > 5) for (const k of [...sections.keys()]) if (Math.abs(k - si) > 2) sections.delete(k);
    }
    return sections.get(si);
  }
  const sentenceAt = async ptr => ((await loadSection(ptr.si)) || [])[ptr.i];

  /* Volgende/vorige zin, ook over hoofdstukgrenzen heen. null = begin/einde boek. */
  async function step(ptr, dir) {
    const n = ctx.book().spine.spineItems.length;
    let si = ptr.si, i = ptr.i + dir;
    for (;;) {
      const list = (await loadSection(si)) || [];
      if (i >= 0 && i < list.length) return { si, i };
      si += dir;
      if (si < 0 || si >= n) return null;
      const next = (await loadSection(si)) || [];
      i = dir > 0 ? 0 : next.length - 1;
    }
  }

  /* Eerste zin die op of na deze plek begint. */
  async function ptrFrom(cfi) {
    const si = new ePub.CFI(cfi).spinePos;
    const list = (await loadSection(si)) || [];
    const i = list.findIndex(s => cmp(s.cfi, cfi) >= 0);
    return i >= 0 ? { si, i } : step({ si, i: list.length - 1 }, 1);
  }

  /* =====================================================================
     AUDIO OPHALEN (met cache)
     ===================================================================== */
  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  }
  // hooguit 2 verzoeken tegelijk naar de server; de eerstvolgende zin staat vooraan
  let busy = 0; const waiters = [];
  const slot = () => (busy < 2 ? (busy++, Promise.resolve()) : new Promise(r => waiters.push(r)));
  const release = () => { const w = waiters.shift(); if (w) w(); else busy--; };

  function err(msg, extra) { return Object.assign(new Error(msg), extra); }

  async function synth(text, voice) {
    if (!navigator.onLine) throw err('Geen internetverbinding', { offline: true });
    if (!Drive.token() || !Drive.hasEmail()) throw err('Log opnieuw in bij Google', { needAuth: true });
    await slot();
    try {
      const tok = Drive.token();
      if (!tok) throw err('Log opnieuw in bij Google', { needAuth: true });
      let r;
      try {
        r = await fetch(BASE + '/synthesize', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice, encoding: ENCODING }),
        });
      } catch { throw err('Geen verbinding met de voorleesserver', { offline: true }); }
      if (r.ok) return await r.blob();
      const msg = (await r.json().catch(() => ({}))).error || 'fout ' + r.status;
      if (r.status === 401) localStorage.removeItem('bw.token');
      throw err(msg, { status: r.status, needAuth: r.status === 401 || /e-mail|ingelogd/i.test(msg) });
    } finally { release(); }
  }

  const audioKey = (text, v) => v + '|' + ENCODING + '|' + text;

  /* lens = lengte van elke zin in dit stuk; geeft { blob, times }. */
  function getAudio(text, voice, lens = [text.length]) {
    const key = audioKey(text, voice);
    if (jobs.has(key)) return jobs.get(key);
    const job = (async () => {
      const id = await sha(key);
      const hit = await Store.ttsGet(id).catch(() => null);
      if (hit && hit.blob) return { blob: hit.blob, times: hit.times && hit.times.length === lens.length ? hit.times : await sentenceTimes(hit.blob, lens) };
      const blob = await synth(text, voice);
      const times = await sentenceTimes(blob, lens);
      Store.ttsPut(id, { blob, times, size: blob.size, t: Date.now() })
        .then(() => { if (++puts % 25 === 0) Store.ttsTrim(CACHE_MAX); })
        .catch(() => {});
      return { blob, times };
    })();
    jobs.set(key, job);
    job.catch(() => jobs.delete(key));
    if (jobs.size > 20) jobs.delete(jobs.keys().next().value);
    return job;
  }
  async function decode(blob) {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    return new Ctx(1, 1, 16000).decodeAudioData(await blob.arrayBuffer());
  }
  /* Begintijd van elke zin; null als de audio niet te ontleden is (dan schatten op de speelduur). */
  async function sentenceTimes(blob, lens) {
    if (lens.length < 2) return [0];
    try {
      const buf = await decode(blob);
      return BwSpeech.alignSamples(buf.getChannelData(0), buf.sampleRate, lens);
    } catch { return null; }
  }

  /* Het stuk (alinea) waar deze zin in zit, met de tekst zoals de stem die moet uitspreken. */
  async function chunkOf(ptr) {
    const list = await loadSection(ptr.si), c = list.chunks[list[ptr.i].chunk];
    const said = list.slice(c.from, c.to + 1).map(s => BwSpeech.speakable(s.text, sayList()));
    return { si: ptr.si, from: c.from, to: c.to, text: said.join(' '), lens: said.map(t => t.length), heading: list[c.from].heading };
  }

  async function prefetch(ptr, gen) {
    let p = ptr, chars = 0, n = 0;
    const v = voice();
    try {
      let c = await chunkOf(p);
      while (n < LOOKAHEAD_MAX && chars < LOOKAHEAD_CHARS) {
        p = await step({ si: c.si, i: c.to }, 1);
        if (!p || gen !== S.gen) return;
        c = await chunkOf(p);
        chars += c.text.length; n++;
        getAudio(c.text, v, c.lens).catch(() => {});
      }
    } catch { /* vooruit ophalen is een extraatje */ }
  }

  /* ---------- eigen uitspraaklijst: [{ w: woord, s: klinkt als }] ---------- */
  let sayCache = null;
  const sayList = () => sayCache || (sayCache = JSON.parse(localStorage.getItem('bw.say') || '[]'));
  function saveSay(list) { sayCache = list; S.track = null; /* ▶ spreekt deze alinea opnieuw in */ localStorage.setItem('bw.say', JSON.stringify(list)); }

  /* =====================================================================
     STEMMEN
     ===================================================================== */
  function voice() { return ctx.settings.ttsVoice || 'Gemini-Algieba'; }

  async function loadVoices(force) {
    const cached = JSON.parse(localStorage.getItem('bw.tts.voices2') || 'null');
    if (!force && cached && cached.t > Date.now() - 7 * 864e5) return cached.list;
    const tok = Drive.token();
    if (!tok || !Drive.hasEmail() || !navigator.onLine) { if (cached) return cached.list; throw err('Log in om de stemmen te zien', { needAuth: true }); }
    const r = await fetch(BASE + '/voices', { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) { if (cached) return cached.list; throw err((await r.json().catch(() => ({}))).error || 'Stemmen ophalen mislukt', { needAuth: r.status === 401 || r.status === 403 }); }
    const list = (await r.json()).voices || [];
    localStorage.setItem('bw.tts.voices2', JSON.stringify({ t: Date.now(), list }));
    return list;
  }
  async function ensureVoice() {
    if (ctx.settings.ttsVoice) return;
    const list = await loadVoices();
    const pick = list.find(v => v.name === 'Gemini-Algieba') || list.find(v => v.type === 'Chirp HD' && v.gender === 'FEMALE') || list.find(v => v.type === 'Chirp HD') || list[0];
    if (pick) { ctx.settings.ttsVoice = pick.name; ctx.saveSettings(); }
  }
  function voiceLabel(v) {
    const short = v.name.replace(/^nl-NL-/, '').replace(/^(Gemini|Chirp3-HD|Chirp-HD|Wavenet|Neural2|Standard)-/, '');
    const g = { FEMALE: 'vrouw', MALE: 'man' }[v.gender] || '';
    return `${short} · ${v.type}${g ? ', ' + g : ''}`;
  }

  /* =====================================================================
     MARKEREN EN MEEBLADEREN
     ===================================================================== */
  function clearHighlight() {
    if (hlWin) { try { hlWin.CSS.highlights.delete('bw-tts'); } catch {} hlWin = null; }
    if (hlAnno) { try { ctx.rendition().annotations.remove(hlAnno, 'highlight'); } catch {} hlAnno = null; }
  }
  function highlight() {
    clearHighlight();
    const rend = ctx.rendition();
    const cfi = S.active && S.cur ? S.cur.cfi : S.mark;
    if (!cfi || !rend) return;
    let range = null;
    try { range = rend.getRange(cfi); } catch {}
    if (!range) return;
    const win = range.startContainer.ownerDocument.defaultView;
    if (win && win.CSS && win.CSS.highlights && win.Highlight) {
      win.CSS.highlights.set('bw-tts', new win.Highlight(range)); hlWin = win;
    } else {
      try { rend.annotations.highlight(cfi, {}, null, 'bw-tts-hl'); hlAnno = cfi; } catch {}
    }
  }
  /* Waar staat deze zin echt op het scherm? Kijkt naar de getekende regels,
     niet naar de paginagrenzen van epub.js (die lopen op smalle schermen te ver door).
     null = niet getekend (ander hoofdstuk); first = begin staat op deze pagina;
     frac = welk deel van de zin op deze pagina staat. */
  function visibility(cfi) {
    const rend = ctx.rendition();
    let range = null;
    try { range = rend && rend.getRange(cfi); } catch {}
    if (!range) return null;
    // een punt (zoals een opgeslagen leespositie): één letter nemen, anders heeft hij geen afmetingen
    if (range.collapsed && range.startContainer.nodeType === 3 && range.startOffset < range.startContainer.nodeValue.length) {
      range = range.cloneRange(); range.setEnd(range.startContainer, range.startOffset + 1);
    }
    const win = range.startContainer.ownerDocument.defaultView, frame = win && win.frameElement;
    if (!frame) return null;
    const fr = frame.getBoundingClientRect(), vr = ctx.viewport().getBoundingClientRect();
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 1 && r.height > 1);
    if (!rects.length) return null;
    // werkt voor bladeren (pagina's naast elkaar) en scrollen (onder elkaar)
    const inView = r => {
      const x = fr.left + r.left + 1, top = fr.top + r.top, bot = fr.top + r.bottom;
      return x >= vr.left - 6 && x < vr.right && top >= vr.top - 6 && bot <= vr.bottom + 6;
    };
    const f = rects[0], fx = fr.left + f.left + 1, fy = fr.top + f.top;
    let vis = 0, total = 0, seen = false, after = false;
    for (const r of rects) {
      total += r.width;
      if (inView(r)) { vis += r.width; seen = true; } else if (seen) after = true;
    }
    return {
      first: inView(f), frac: total ? vis / total : 1, continues: after,
      before: fx < vr.left - 6 || fy < vr.top - 6,            // zin begint vóór het scherm
      all: rects.every(inView),                                // hele zin in beeld
      top: fy - vr.top, height: vr.height,                     // voor scrollen
      left: fx - vr.left,                                      // voor bladeren: hoeveel pagina's verderop
    };
  }
  const isVisible = cfi => { const v = visibility(cfi); return !!(v && (ctx.scrollMode() ? v.all : v.first)); };

  /* Zorg dat deze zin echt op het scherm staat (na springen, herschikken of wisselen van weergave). */
  async function reveal(cfi) {
    if (!cfi || !ctx.rendition()) return;
    const g0 = S.gen, live = () => g0 === S.gen;   // afbreken als er intussen iets anders gebeurt
    let v = visibility(cfi);
    if (!v) { await Promise.race([ctx.goTo(cfi), wait(2000)]); if (!live()) return; v = visibility(cfi); }
    if (ctx.scrollMode()) {
      // zin op ongeveer een vijfde van boven zetten, als hij niet helemaal in beeld is
      if (v && !v.all) ctx.scrollBy(v.top - v.height * 0.2);
    } else {
      // epub.js komt soms een of meer pagina's te vroeg of te laat uit:
      // uitrekenen op welke pagina de zin staat en daar in één keer heen springen
      for (let i = 0; i < 3 && v && !v.first && live(); i++) {
        const w = ctx.pageWidth();
        let n = w ? Math.floor((v.left + 6) / w) : 0;
        if (!n) n = v.before ? -1 : 1;
        await Promise.race([ctx.turn(n), wait(1500)]);
        v = visibility(cfi);
      }
    }
    if (live()) highlight();
  }

  async function showSentence(s, gen) {
    S.cur = s; S.turnAt = null; S.userMoved = false; S.mark = null;
    ctx.savePlace(s.cfi);                 // luisteren telt mee als leespositie, ook met het scherm uit
    if (document.hidden) return;          // niets te tekenen; bijwerken gebeurt bij terugkomen
    if (!isVisible(s.cfi)) await reveal(s.cfi);
    if (gen !== S.gen || S.cur !== s) return;
    // loopt de zin door op de volgende pagina? Dan halverwege omslaan
    const v = !document.hidden && !ctx.scrollMode() && visibility(s.cfi);
    if (v && v.first && v.continues && v.frac > 0.05 && v.frac < 0.98) S.turnAt = v.frac;
    highlight();
  }

  /* Volgen welke zin er klinkt binnen de alinea. */
  const startOf = i => { const t = S.track; return !t || i <= t.from ? 0 : i > t.to ? audio.duration : t.times[i - t.from]; };
  async function follow() {
    const t = S.track;
    if (!t || !S.playing || S.switching || !audio.duration || audio.seeking) return;
    let i = t.from;
    while (i < t.to && audio.currentTime >= startOf(i + 1)) i++;
    if (i > S.ptr.i) {
      const gen = S.gen, s = await sentenceAt({ si: t.si, i });
      if (gen !== S.gen || t !== S.track || !S.playing || S.ptr.i >= i) return;
      S.ptr = { si: t.si, i };
      showSentence(s, gen);
      return;
    }
    if (!S.turnAt || document.hidden) return;
    const a = startOf(S.ptr.i), b = startOf(S.ptr.i + 1);
    if ((audio.currentTime - a) / (b - a) >= S.turnAt) {
      S.turnAt = null;
      Promise.race([ctx.next(), wait(1500)]).then(highlight);
    }
  }
  audio.addEventListener('timeupdate', follow);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !S.active || !S.cur || S.userMoved) return;
    const s = S.cur;
    reveal(s.cfi).then(() => { if (S.cur === s && S.playing) showSentence(s, S.gen); });
  });

  /* =====================================================================
     AFSPELEN
     ===================================================================== */
  async function playAt(ptr) {
    const gen = ++S.gen;
    S.ptr = ptr; S.active = true;
    let s, c;
    try { s = await sentenceAt(ptr); if (s) c = await chunkOf(ptr); } catch (e) { if (gen === S.gen) fail(e); return; }
    if (gen !== S.gen) return;
    if (!s) return finish();
    await showSentence(s, gen);
    if (gen !== S.gen) return;
    const key = audioKey(c.text, voice());
    if (!S.track || S.track.key !== key || S.track.si !== c.si || S.track.from !== c.from || !audio.src) {
      S.track = null; S.loading = true; update();
      let got;
      // de natuurlijke stemmen hebben even nodig: melden, en het volgende stuk alvast mee laten lopen
      const slow = setTimeout(() => { if (gen === S.gen && S.loading && S.playing) ctx.toast('De stem spreekt dit stuk in, een paar tellen…', 6000); }, 1500);
      const job = getAudio(c.text, voice(), c.lens);
      job.catch(() => {}).then(() => clearTimeout(slow));
      if (S.playing) prefetch(ptr, gen);
      try { got = await job; } catch (e) { if (gen === S.gen) fail(e); return; }
      if (gen !== S.gen) return;
      S.switching = true;
      if (curUrl) URL.revokeObjectURL(curUrl);
      curUrl = URL.createObjectURL(got.blob);
      const ready = new Promise(r => { audio.onloadedmetadata = audio.onerror = r; });
      audio.src = curUrl;
      await Promise.race([ready, wait(3000)]);
      if (gen !== S.gen) return;
      S.track = { key, si: c.si, from: c.from, to: c.to, times: got.times || BwSpeech.estimate(c.lens, 0, audio.duration || 1) };
    }
    S.loading = false; S.switching = true;
    audio.defaultPlaybackRate = audio.playbackRate = rate();
    audio.preservesPitch = true;
    const at = startOf(ptr.i);
    if (Math.abs(audio.currentTime - at) > 0.05) audio.currentTime = at;
    if (!S.playing) { S.switching = false; update(); return; } // intussen op pauze gezet
    try { await audio.play(); }
    catch (e) {
      if (gen !== S.gen) return;
      S.switching = false; S.playing = false; update(); ctx.toast('Tik op ▶ om voor te lezen');
      return;
    }
    if (gen !== S.gen) return;
    S.switching = false;
    update();
    prefetch(ptr, gen);
  }

  audio.addEventListener('ended', async () => {
    if (!S.playing || !S.ptr || !S.track) return;
    const gen = S.gen;
    let nx = null, head = false;
    try {
      nx = await step({ si: S.track.si, i: S.track.to }, 1);
      if (nx) head = (await sentenceAt({ si: S.track.si, i: S.track.to })).heading || (await sentenceAt(nx)).heading;
    } catch (e) { return fail(e); }
    if (gen !== S.gen) return;
    if (!nx) return finish(true);
    // korte adempauze tussen alinea's, iets langer rond een kop
    if (!document.hidden) { await wait((head ? 600 : 200) / rate()); if (gen !== S.gen) return; }
    if (S.playing) playAt(nx); else { S.ptr = nx; S.pendingNext = true; }
  });
  // gepauzeerd van buitenaf (koptelefoon eruit, ander geluid)
  audio.addEventListener('pause', () => {
    if (S.switching || audio.ended || !S.playing) return;
    S.playing = false; update();
  });

  function fail(e) {
    S.loading = false; S.playing = false; S.switching = false;
    audio.pause();
    if (e && e.needAuth) { S.needAuth = true; ctx.toast('Log opnieuw in bij Google — tik op ▶'); }
    else if (e && e.offline) ctx.toast('Geen verbinding — voorlezen gepauzeerd');
    else if (e && e.status === 429) ctx.toast('Daglimiet voor voorlezen bereikt');
    else ctx.toast('Voorlezen lukt niet: ' + ((e && e.message) || e));
    update();
  }
  function finish(end) {
    stop({ keepPage: true });
    if (end) ctx.toast('Einde van het boek');
  }

  /* Vanuit een tik: zorgt dat er een geldige login met e-mail is. false = login loopt. */
  function ensureAuth(then) {
    if (!navigator.onLine) return true; // offline: alleen al bewaarde audio
    const ok = Drive.token() && Drive.hasEmail() && Drive.tokenLeft() > 10 * 60 * 1000 && !S.needAuth;
    if (ok) return true;
    Drive.connect().then(() => { S.needAuth = false; then(); }).catch(e => ctx.toast(e.message));
    return false;
  }

  async function start() {
    const loc = ctx.loc();
    if (!loc || !loc.start || !ctx.book()) return;
    const gen = ++S.gen;
    S.active = true; S.playing = true; S.loading = true; update();
    let ptr = null;
    try {
      await ensureVoice();
      const place = ctx.place(), last = S.cur && S.cur.cfi;
      // de laatst voorgelezen zin staat nog in beeld: daar verder, anders op de leesplek
      ptr = await ptrFrom(last && isVisible(last) ? last : place || loc.start.cfi);
    } catch (e) { if (gen === S.gen) fail(e); return; }
    if (gen !== S.gen) return;
    if (!ptr) { ctx.toast('Hier staat geen tekst om voor te lezen'); return stop({ keepPage: true }); }
    playAt(ptr);
  }

  /* ▶: hervatten als de gepauzeerde zin nog op het scherm staat, anders beginnen op deze pagina. */
  function play() {
    if (!enabled) return ctx.toast('Voorlezen is niet beschikbaar');
    if (!ensureAuth(play)) return;
    if (S.active && S.loading) { S.playing = true; update(); return; }
    if (S.active && S.pendingNext && !S.userMoved) { S.playing = true; S.pendingNext = false; update(); return playAt(S.ptr); }
    S.pendingNext = false;
    if (S.active && S.cur && S.track && audio.src && !audio.ended && (!S.userMoved || isVisible(S.cur.cfi))) {
      S.playing = true; S.switching = true; S.userMoved = false;
      ctx.savePlace(S.cur.cfi);
      const v = visibility(S.cur.cfi);
      if (!document.hidden && !(v && v.frac > 0)) reveal(S.cur.cfi);
      audio.playbackRate = rate();
      audio.play().then(() => { S.switching = false; update(); highlight(); }).catch(() => { S.switching = false; start(); });
      return;
    }
    start();
  }
  function pause() {
    S.playing = false;
    audio.pause();
    update();
  }
  function toggle() { S.playing ? pause() : play(); }

  /* Stoppen. Heeft de lezer niet zelf verder gebladerd, dan blijft de laatst
     voorgelezen zin in beeld en gemarkeerd, tot je zelf bladert of scrolt.
     De plek zelf is al bewaard (ctx.savePlace). */
  function stop({ keepPage = false, silent = false } = {}) {
    S.gen++;
    S.switching = true; audio.pause(); audio.removeAttribute('src'); audio.load(); S.switching = false;
    const cur = S.cur, moved = S.userMoved;
    Object.assign(S, { active: false, playing: false, loading: false, ptr: null, cur: null, turnAt: null, userMoved: false, track: null, pendingNext: false });
    S.mark = cur && !moved && !silent && !keepPage ? cur.cfi : null;
    clearHighlight();
    if (!silent) update();
    if (S.mark) highlight();
  }

  async function skip(dir) {
    if (!S.ptr) return;
    let target = S.ptr;
    // terug: binnen de eerste 2 seconden naar de vorige zin, anders deze zin opnieuw
    if (dir > 0 || audio.currentTime - startOf(S.ptr.i) < 2) target = await step(S.ptr, dir);
    if (!target) return;
    S.playing = true; S.pendingNext = false;
    S.switching = true; audio.pause();
    playAt(target);
  }

  /* De lezer bladert zelf: voorlezen pauzeren (positie blijft bewaard). */
  function userNav() {
    if (S.active) S.userMoved = true;
    if (S.mark) { S.mark = null; clearHighlight(); }
    if (S.playing) { pause(); ctx.toast('Voorlezen gepauzeerd — ▶ leest verder vanaf de plek die je ziet'); }
  }

  /* =====================================================================
     BEDIENING
     ===================================================================== */
  const ICON = {
    play: '<path d="M8 5v14l11-7z"/>',
    pause: '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>',
    prev: '<path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/>',
    next: '<path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/>',
  };
  const setIcon = (btn, path) => { btn.querySelector('svg').innerHTML = path; };

  /* De balk ligt over de pagina heen (de tekst verschuift nooit) en krimpt na een paar
     tellen tot een klein knopje onderaan, zodat de onderste regels leesbaar blijven. */
  let barTimer = null;
  function expandBar() {
    const bar = $('#tts-bar');
    bar.classList.remove('mini');
    clearTimeout(barTimer);
    barTimer = setTimeout(() => bar.classList.add('mini'), 4000);
  }

  function update() {
    const bar = $('#tts-bar');
    if (!bar) return;
    bar.hidden = !S.active;
    const reader = $('#reader');
    if (reader.classList.contains('tts-on') !== S.active) { reader.classList.toggle('tts-on', S.active); expandBar(); }
    const playBtn = $('#tts-play');
    playBtn.classList.toggle('loading', S.loading && S.playing);
    setIcon(playBtn, S.playing ? ICON.pause : ICON.play);
    playBtn.setAttribute('aria-label', S.playing ? 'Pauze' : 'Voorlezen');
    $('#tts-rate').textContent = fmtRate(rate());
    const lbl = $('#r-tts span'); if (lbl) lbl.textContent = S.playing ? 'Pauze' : 'Voorlezen';
    media();
  }

  function media() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!S.active) { ms.playbackState = 'none'; return; }
    try {
      ms.metadata = new MediaMetadata({ title: ctx.title() || 'Bladwijzer', artist: ctx.author() || '', album: 'Bladwijzer',
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] });
      ms.playbackState = S.playing ? 'playing' : 'paused';
    } catch {}
  }
  if ('mediaSession' in navigator) {
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
    set('play', () => play());
    set('pause', () => pause());
    set('previoustrack', () => skip(-1));
    set('nexttrack', () => skip(1));
    set('stop', () => stop());
  }

  function setRate(r) {
    ctx.settings.ttsRate = Math.round(Math.min(2, Math.max(0.75, r)) * 100) / 100;
    ctx.saveSettings();
    audio.playbackRate = audio.defaultPlaybackRate = rate();
    syncSheet(); update();
  }
  function cycleRate() {
    const cur = rate(), nx = RATES.find(r => r > cur + 0.001);
    setRate(nx || RATES[0]);
  }

  /* ---------- instellingen-paneel ---------- */
  async function syncSheet() {
    const r = rate();
    $('#tts-rate-range').value = r;
    $('#tts-rate-out').textContent = fmtRate(r);
  }
  async function fillVoices(force) {
    const sel = $('#tts-voice'), note = $('#tts-voice-note');
    note.textContent = '';
    let list = [];
    try { list = await loadVoices(force); }
    catch (e) { note.textContent = e.message; }
    sel.innerHTML = '';
    const groups = {};
    for (const v of list) (groups[v.type] = groups[v.type] || []).push(v);
    for (const [type, vs] of Object.entries(groups)) {
      const og = document.createElement('optgroup'); og.label = type;
      for (const v of vs) { const o = document.createElement('option'); o.value = v.name; o.textContent = voiceLabel(v); og.append(o); }
      sel.append(og);
    }
    if (!list.some(v => v.name === voice())) {
      const o = document.createElement('option'); o.value = voice(); o.textContent = voice().replace(/^nl-NL-/, ''); sel.prepend(o);
    }
    sel.value = voice();
  }
  async function showCache() {
    const out = $('#tts-cache');
    out.textContent = 'Berekenen…';
    try {
      const b = await Store.ttsTrim();
      out.textContent = 'Bewaarde voorlees-audio: ' + (b > 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.round(b / 1024) + ' kB') + ' (max. 300 MB)';
    } catch { out.textContent = ''; }
  }
  function openSettings() {
    syncSheet(); showCache();
    fillVoices(false);
    ctx.openSheet('#sheet-tts');
  }

  async function sample() {
    if (!ensureAuth(sample)) return;
    if (S.playing) pause();
    const btn = $('#tts-sample'); btn.disabled = true; btn.textContent = 'Laden…';
    try {
      const { blob } = await getAudio(SAMPLE, voice());
      if (sampleAudio) { sampleAudio.pause(); URL.revokeObjectURL(sampleAudio.src); }
      sampleAudio = new Audio(URL.createObjectURL(blob));
      sampleAudio.playbackRate = rate(); sampleAudio.preservesPitch = true;
      await sampleAudio.play();
    } catch (e) { if (e && e.needAuth) S.needAuth = true; ctx.toast(e.message || 'Beluisteren mislukt'); }
    finally { btn.disabled = false; btn.textContent = 'Beluister'; }
  }

  /* ---------- eigen uitspraak ---------- */
  function renderSay() {
    const ul = $('#say-list'); ul.innerHTML = '';
    for (const it of sayList()) {
      const li = document.createElement('li'), t = document.createElement('span'), b = document.createElement('button');
      t.textContent = it.w + ' → ' + it.s;
      b.type = 'button'; b.className = 'btn ghost'; b.textContent = 'Wis'; b.setAttribute('aria-label', it.w + ' wissen');
      b.addEventListener('click', () => { saveSay(sayList().filter(x => x !== it)); renderSay(); });
      li.append(t, b); ul.append(li);
    }
    if (!ul.children.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = 'Nog geen woorden'; ul.append(li); }
  }
  async function hearSay() {
    const s = $('#say-as').value.trim() || $('#say-word').value.trim();
    if (!s) return ctx.toast('Vul eerst een woord in');
    if (!ensureAuth(hearSay)) return;
    if (S.playing) pause();
    try {
      const { blob } = await getAudio(s, voice());
      if (sampleAudio) { sampleAudio.pause(); URL.revokeObjectURL(sampleAudio.src); }
      sampleAudio = new Audio(URL.createObjectURL(blob));
      await sampleAudio.play();
    } catch (e) { if (e && e.needAuth) S.needAuth = true; ctx.toast(e.message || 'Beluisteren mislukt'); }
  }
  function addSay() {
    const w = $('#say-word').value.trim(), s = $('#say-as').value.trim();
    if (!w || !s) return ctx.toast('Vul beide vakken in');
    saveSay([...sayList().filter(x => x.w.toLowerCase() !== w.toLowerCase()), { w, s }].sort((a, b) => a.w.localeCompare(b.w)));
    $('#say-word').value = $('#say-as').value = '';
    renderSay();
  }

  function bind() {
    if (!enabled) { const b = $('#r-tts'); if (b) b.hidden = true; return; }
    setIcon($('#tts-prev'), ICON.prev); setIcon($('#tts-next'), ICON.next); setIcon($('#tts-play'), ICON.play);
    $('#tts-bar').addEventListener('click', expandBar, true);
    $('#tts-play').addEventListener('click', toggle);
    $('#tts-prev').addEventListener('click', () => skip(-1));
    $('#tts-next').addEventListener('click', () => skip(1));
    $('#tts-rate').addEventListener('click', cycleRate);
    $('#tts-settings').addEventListener('click', openSettings);
    $('#tts-close').addEventListener('click', () => stop());
    $('#tts-voice').addEventListener('change', e => {
      ctx.settings.ttsVoice = e.target.value; ctx.saveSettings();
      if (S.active && S.ptr) playAt(S.ptr); // zin opnieuw met de nieuwe stem
    });
    $('#tts-rate-range').addEventListener('input', e => setRate(Number(e.target.value)));
    $('#tts-sample').addEventListener('click', sample);
    $('#tts-say').addEventListener('click', () => { if (S.playing) pause(); renderSay(); $('#dlg-say').showModal(); });
    $('#say-add').addEventListener('click', addSay);
    $('#say-hear').addEventListener('click', hearSay);
    $('#say-close').addEventListener('click', () => $('#dlg-say').close());
    $('#tts-voices-refresh').addEventListener('click', () => { if (ensureAuth(() => fillVoices(true))) fillVoices(true); });
    $('#tts-clear').addEventListener('click', async () => { await Store.ttsClear(); jobs.clear(); showCache(); ctx.toast('Voorleescache geleegd'); });
  }
  bind();

  return {
    enabled,
    toggle, play, pause, stop, userNav, openSettings,
    refresh: () => { if (S.active || S.mark) highlight(); },
    reveal,
    where: visibility,
    expandBar,
    reset: () => { stop({ silent: true }); S.mark = null; sections.clear(); jobs.clear(); S.needAuth = false; update(); },
    get active() { return S.active; },
    get playing() { return S.playing; },
  };
};
