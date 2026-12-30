/* Bladwijzer — tekst klaarmaken voor de voorleesstem.
 *
 *   splitSentences(text)      zinnen als [begin, eind], zonder te breken op afkortingen
 *   speakable(text, words)    wat de stem moet zeggen (afkortingen voluit, eigen uitspraaklijst)
 *   makeChunks(sentences)     zinnen bundelen tot alinea's, zodat de stem het verband hoort
 *   alignFrames(...)          waar in de audio begint elke zin? (aan de hand van de stiltes)
 *
 * Geen DOM nodig, dus los te testen.
 */
const BwSpeech = (() => {
  'use strict';
  const MAX_SENTENCE = 900;     // langere zinnen worden opgeknipt (server: max 1500 tekens)
  const CHUNK_MAX = 600;        // zoveel tekens tegelijk inspreken
  const CHUNK_MIN = 250;        // korte alinea's (dialoog) bundelen tot ongeveer deze lengte

  /* Onzichtbare tekens: zachte afbreekstreepjes, nulbreedte-spaties e.d. */
  const INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g;
  const L = '(?<![\\p{L}\\p{N}])';   // begin van een woord
  const R = '(?![\\p{L}\\p{N}])';    // einde van een woord

  /* ---------- afkortingen ---------- */
  // [patroon, voluit, kan een zin afsluiten]
  const ABBR = [
    ['dhr\\.', 'de heer'], ['mevr\\.', 'mevrouw'], ['mw\\.', 'mevrouw'], ['mej\\.', 'mejuffrouw'],
    ['drs\\.', 'doctorandus'], ['dr\\.', 'doctor'], ['prof\\.', 'professor'], ['ir\\.', 'ingenieur'], ['ing\\.', 'ingenieur'],
    ['ds\\.', 'dominee'], ['st\\.(?=\\s*\\p{Lu})', 'sint'],
    ['bijv\\.', 'bijvoorbeeld'], ['bv\\.', 'bijvoorbeeld'],
    ['o\\.\\s?a\\.', 'onder andere'], ['d\\.\\s?w\\.\\s?z\\.', 'dat wil zeggen'], ['m\\.a\\.w\\.', 'met andere woorden'],
    ['m\\.b\\.t\\.', 'met betrekking tot'], ['m\\.b\\.v\\.', 'met behulp van'], ['t\\.a\\.v\\.', 'ten aanzien van'],
    ['i\\.v\\.m\\.', 'in verband met'], ['i\\.p\\.v\\.', 'in plaats van'], ['t\\.o\\.v\\.', 'ten opzichte van'],
    ['n\\.a\\.v\\.', 'naar aanleiding van'], ['o\\.l\\.v\\.', 'onder leiding van'], ['t\\.g\\.v\\.', 'ten gevolge van'],
    ['m\\.n\\.', 'met name'], ['z\\.g\\.', 'zogenaamde'], ['zgn\\.', 'zogenaamde'], ['a\\.h\\.w\\.', 'als het ware'],
    ['resp\\.', 'respectievelijk'], ['evt\\.', 'eventueel'], ['incl\\.', 'inclusief'], ['excl\\.', 'exclusief'],
    ['vgl\\.', 'vergelijk'], ['ca\\.', 'circa'], ['nr\\.', 'nummer'], ['blz\\.', 'bladzijde'], ['pag\\.', 'pagina'],
    ['hfst\\.', 'hoofdstuk'], ['max\\.(?=\\s*\\d)', 'maximaal'], ['min\\.(?=\\s*\\d)', 'minimaal'],
    ['enz\\.', 'enzovoort', true], ['etc\\.', 'et cetera', true], ['e\\.d\\.', 'en dergelijke', true],
    ['a\\.u\\.b\\.', 'alstublieft', true], ['s\\.v\\.p\\.', 'alstublieft', true], ['z\\.s\\.m\\.', 'zo snel mogelijk', true],
    ['jl\\.', 'jongstleden', true], ['a\\.s\\.', 'aanstaande', true], ['jr\\.', 'junior', true], ['sr\\.', 'senior', true],
    ['v\\.\\s?Chr\\.', 'voor Christus', true], ['n\\.\\s?Chr\\.', 'na Christus', true],
  ].map(([src, full, end]) => ({ re: new RegExp(L + src, 'giu'), full, end: !!end, src }));
  const TITLES = [ // hoofdlettergevoelig: Engels 'Mr. Smith', Nederlands 'mr. Jansen'
    [new RegExp(L + 'Mr\\.(?=\\s)', 'gu'), 'mister'], [new RegExp(L + 'Mrs\\.(?=\\s)', 'gu'), 'missis'],
    [new RegExp(L + 'mr\\.(?=\\s)', 'gu'), 'meester'],
  ];
  // na deze afkortingen gaat de zin altijd door
  const OPEN_ABBR = new RegExp(L + '(?:' + ABBR.filter(a => !a.end).map(a => a.src.replace(/\(\?=.*$/, '')).join('|') + '|mrs?\\.|\\p{Lu}\\.)$', 'iu');

  /* ---------- zinnen ---------- */
  const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('nl', { granularity: 'sentence' }) : null;

  function splitSentences(text) {
    const raw = [];
    if (segmenter) for (const s of segmenter.segment(text)) raw.push([s.index, s.index + s.segment.length]);
    else { const re = /[^.!?…]+(?:[.!?…]+["'”’»)]*\s*|$)/g; let m; while ((m = re.exec(text)) && m[0]) raw.push([m.index, m.index + m[0].length]); }

    // stukken die bij elkaar horen weer samenvoegen: 'Dhr. | Jansen', '"Kom je?" | vroeg ze.'
    const merged = [];
    for (const [a, b] of raw) {
      const prev = merged[merged.length - 1];
      if (prev) {
        const before = text.slice(prev[0], prev[1]).replace(INVISIBLE, '').trimEnd();
        const after = text.slice(a, b).replace(INVISIBLE, '').trimStart();
        if ((OPEN_ABBR.test(before) || /^["'“‘„(«–—-]*\s*\p{Ll}/u.test(after)) && b - prev[0] <= MAX_SENTENCE) { prev[1] = b; continue; }
      }
      merged.push([a, b]);
    }

    const out = [];
    for (let [a, b] of merged) {
      while (a < b && /\s/.test(text[a])) a++;
      while (b > a && /\s/.test(text[b - 1])) b--;
      if (!/[\p{L}\p{N}]/u.test(text.slice(a, b))) continue;
      while (b - a > MAX_SENTENCE) {
        const part = text.slice(a, a + MAX_SENTENCE);
        let cut = Math.max(part.lastIndexOf(', '), part.lastIndexOf('; '), part.lastIndexOf(': '));
        if (cut < MAX_SENTENCE / 2) cut = part.lastIndexOf(' ');
        if (cut < 1) cut = MAX_SENTENCE - 1;
        out.push([a, a + cut + 1]);
        a += cut + 1; while (a < b && /\s/.test(text[a])) a++;
      }
      if (b > a) out.push([a, b]);
    }
    return out;
  }

  /* ---------- uitspraak ---------- */
  const ROMAN = { I: 1, V: 5, X: 10, L: 50 };
  const roman = s => [...s].reduce((sum, c, i) => sum + (ROMAN[c] < (ROMAN[s[i + 1]] || 0) ? -ROMAN[c] : ROMAN[c]), 0);
  const ORD = ['', 'eerste', 'tweede', 'derde', 'vierde', 'vijfde', 'zesde', 'zevende', 'achtste', 'negende', 'tiende',
    'elfde', 'twaalfde', 'dertiende', 'veertiende', 'vijftiende', 'zestiende', 'zeventiende', 'achttiende'];
  const KINGS = 'Willem|Lodewijk|Karel|Filips|Hendrik|Frederik|Napoleon|George|Elizabeth|Jacobus|Edward|Richard|Johannes|Paulus|Pius|Benedictus|Leopold|Albert|Christiaan|Peter|Alexander|Nicolaas';
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const upFirst = s => s.charAt(0).toUpperCase() + s.slice(1);

  /* Woorden in hoofdletters ('DE OUDE MAN LIEP') worden anders letter voor letter gespeld.
     Losse afkortingen (NOS, GGZ) blijven staan. */
  function fixCaps(t) {
    return t.replace(/(?<![\p{L}\p{N}])\p{Lu}{2,}(?:[\s'’-]+\p{Lu}+(?![\p{Ll}]))*(?![\p{L}\p{N}])/gu, m => {
      const words = m.split(/[\s'’-]+/);
      const isText = words.length === 1 ? m.length >= 6 : words.some(w => w.length >= 4);
      return isText ? upFirst(m.toLowerCase()) : m;
    });
  }

  function speakable(text, words) {
    let t = String(text).replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    // eigen uitspraaklijst gaat voor alles
    for (const { w, s } of words || []) {
      if (w && s) t = t.replace(new RegExp(L + escapeRe(w) + (/[\p{L}\p{N}]$/u.test(w) ? R : ''), 'giu'), () => s);
    }
    t = t.replace(/\s?\[\d{1,3}\]/g, '').replace(/[_*]+/g, '');
    t = t.replace(new RegExp(L + '(hoofdstuk|deel|boek)\\s+([IVXL]+)' + R, 'giu'), (m, a, b) => (/^[IVXL]+$/.test(b) ? a + ' ' + roman(b) : m));
    t = fixCaps(t);
    for (const { re, full } of ABBR) {
      t = t.replace(re, (m, ...a) => {
        const at = a.find(x => typeof x === 'number');
        const out = at === 0 && /\p{Lu}/u.test(m[0]) ? upFirst(full) : full;
        // punt van de afkorting was ook de punt van de zin
        return out + (/^["'”’»)]*$/.test(t.slice(at + m.length)) ? '.' : '');
      });
    }
    for (const [re, full] of TITLES) t = t.replace(re, full);
    t = t.replace(new RegExp(L + '(' + KINGS + ')\\s+([IVX]+)' + R, 'gu'), (m, a, b) => (ORD[roman(b)] ? a + ' de ' + ORD[roman(b)] : m))
      .replace(new RegExp(L + 'p\\.\\s?(?=\\d)', 'gu'), 'pagina ')
      .replace(new RegExp(L + 't/m' + R, 'giu'), 'tot en met')
      .replace(new RegExp(L + 'km/u' + R, 'giu'), 'kilometer per uur')
      .replace(/(\d)\s?km(?![\p{L}\p{N}])/gu, '$1 kilometer')
      .replace(/(\d)\s?kg(?![\p{L}\p{N}])/gu, '$1 kilo')
      .replace(/(\d)\s?cm(?![\p{L}\p{N}])/gu, '$1 centimeter')
      .replace(/(\d)\s?%/g, '$1 procent')
      .replace(/€\s?(\d[\d.]*)(?:,(\d{2}|-+|–))?/g, (m, e, c) => e + ' euro' + (c && /\d/.test(c) && c !== '00' ? ' ' + Number(c) : ''))
      .replace(/(?<!\d)(\d{1,2})[.:](\d{2})\s?(?:uur|u\.)(?![\p{L}\p{N}])/gu, (m, h, min) => Number(h) + ' uur' + (min === '00' ? '' : ' ' + Number(min)))
      .replace(/\s&\s/g, ' en ')
      .replace(/\s+/g, ' ').trim();
    return t;
  }

  /* ---------- zinnen bundelen ----------
     sentences: [{ text, block, heading }] in leesvolgorde. Geeft [{ from, to }] (to = tot en met).
     De indeling hangt alleen van de tekst af, dus dezelfde alinea levert altijd dezelfde
     (al bewaarde) audio op, waar je ook begint. */
  function makeChunks(sentences) {
    const chunks = [];
    let c = null, len = 0;
    sentences.forEach((s, i) => {
      const prev = sentences[i - 1];
      let fits = c && len + s.text.length + 1 <= CHUNK_MAX;
      if (fits && prev.block !== s.block) {
        fits = !prev.heading && !s.heading && len < CHUNK_MIN && /[.!?…]["'”’»)]*$/.test(prev.text);
      }
      if (fits) { c.to = i; len += s.text.length + 1; }
      else { c = { from: i, to: i }; len = s.text.length; chunks.push(c); }
      s.chunk = chunks.length - 1;
    });
    return chunks;
  }

  /* ---------- waar begint elke zin in de audio? ----------
     samples: mono-audio, lens: lengte van elke zin in tekens. Geeft begintijden in seconden.
     Eerst schatten op lengte, daarna de grenzen op echte stiltes leggen (dynamisch programmeren). */
  function alignSamples(samples, sampleRate, lens) {
    const n = lens.length, total = samples.length / sampleRate;
    const step = Math.max(1, Math.round(sampleRate * 0.01)), frames = Math.floor(samples.length / step);
    if (n < 2 || frames < 10) return estimate(lens, 0, total);
    const rms = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      for (let i = f * step, e = i + step; i < e; i++) sum += samples[i] * samples[i];
      rms[f] = Math.sqrt(sum / step);
    }
    const loud = Float32Array.from(rms).sort()[Math.floor(frames * 0.9)];
    const thr = Math.max(loud * 0.06, 0.0005);
    let first = 0, last = frames - 1;
    while (first < last && rms[first] < thr) first++;
    while (last > first && rms[last] < thr) last--;
    const t0 = first * 0.01, t1 = (last + 1) * 0.01;
    const gaps = [];
    for (let f = first; f <= last; f++) {
      if (rms[f] >= thr) continue;
      const a = f; while (f <= last && rms[f] < thr) f++;
      if (f - a >= 12) gaps.push({ a: a * 0.01, b: f * 0.01 });
    }
    const guess = estimate(lens, t0, t1);
    if (gaps.length < n - 1) return guess;

    // kies n-1 stiltes: zinsduur moet bij de zinslengte passen, langere stiltes hebben voorkeur
    const dur = i => (i + 1 < n ? guess[i + 1] : t1) - guess[i];
    const fit = (len, i) => { const d = len - dur(i); return d * d / (dur(i) + 0.5); };
    const G = gaps.length, bonus = g => 3 * Math.min(g.b - g.a, 0.9);
    let cost = gaps.map(g => fit(g.a - t0, 0) - bonus(g));
    const back = [];
    for (let k = 1; k < n - 1; k++) {
      const next = new Array(G).fill(Infinity), from = new Array(G).fill(-1);
      for (let j = k; j < G; j++) for (let i = k - 1; i < j; i++) {
        const v = cost[i] + fit(gaps[j].a - gaps[i].b, k) - bonus(gaps[j]);
        if (v < next[j]) { next[j] = v; from[j] = i; }
      }
      back.push(from); cost = next;
    }
    let best = -1, min = Infinity;
    for (let j = 0; j < G; j++) { const v = cost[j] + fit(t1 - gaps[j].b, n - 1); if (v < min) { min = v; best = j; } }
    if (best < 0) return guess;
    const times = new Array(n); times[0] = 0;
    for (let k = n - 1; k >= 1; k--) { times[k] = Math.max(0, gaps[best].b - 0.06); if (k > 1) best = back[k - 2][best]; }
    return times;
  }
  function estimate(lens, t0, t1) {
    const w = lens.map(l => l + 8), sum = w.reduce((a, b) => a + b, 0), out = [];
    let at = t0;
    for (const x of w) { out.push(at); at += (t1 - t0) * x / sum; }
    out[0] = 0;
    return out;
  }

  return { splitSentences, speakable, makeChunks, alignSamples, estimate };
})();
if (typeof module !== 'undefined') module.exports = BwSpeech;
