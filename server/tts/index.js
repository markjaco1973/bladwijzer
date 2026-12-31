/* Bladwijzer — tussenserver voor voorlezen.
 *
 * Draait als Cloud Run function onder een eigen serviceaccount dat alleen
 * Text-to-Speech en Gemini (Vertex AI) mag gebruiken. Er bestaat dus nergens een API-sleutel.
 *
 * De app stuurt het Google-toegangstoken van de gebruiker mee. Hier wordt
 * gecontroleerd dat het token voor de Bladwijzer-Client-ID is uitgegeven en
 * bij een toegestaan e-mailadres hoort.
 *
 * Instellingen (omgevingsvariabelen):
 *   CLIENT_ID         OAuth Client-ID van Bladwijzer
 *   ALLOWED_EMAILS    komma-gescheiden e-mailadressen die mogen voorlezen
 *   ALLOWED_ORIGINS   komma-gescheiden adressen waar de app draait (CORS)
 *   DAILY_CHAR_LIMIT  maximaal aantal tekens per dag per instantie (standaard 300000)
 *
 * Routes:
 *   GET  /voices      Nederlandse stemmen
 *   POST /synthesize  { text, voice, encoding? } -> audio (ogg/opus of mp3)
 */
const functions = require('@google-cloud/functions-framework');
const { GoogleAuth } = require('google-auth-library');

const CLIENT_ID = (process.env.CLIENT_ID || '').trim();
const ALLOWED_EMAILS = list(process.env.ALLOWED_EMAILS).map(s => s.toLowerCase());
const ALLOWED_ORIGINS = list(process.env.ALLOWED_ORIGINS);
const DAILY_CHAR_LIMIT = Number(process.env.DAILY_CHAR_LIMIT) || 300000;
const MAX_TEXT = 1500;           // tekens per verzoek
const LANG = 'nl-NL';
const TTS = 'https://texttospeech.googleapis.com/v1';

/* Gemini-stemmen: veel natuurlijker, en ze krijgen een leesopdracht mee. In de app heten ze 'Gemini-<naam>'.
   Weigert Gemini een stuk (storing of inhoudsfilter) of klopt de duur niet, dan spreekt de Chirp-stem met dezelfde naam het in. */
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-tts';
const GEMINI_VOICES = { Algieba: 'MALE', Charon: 'MALE', Aoede: 'FEMALE', Sulafat: 'FEMALE' };
// In het Engels: een Nederlandse opdracht leest Gemini hardop mee voor
const GEMINI_PROMPT = 'Read aloud in a warm, calm, natural tone, like an experienced Dutch audiobook narrator, ' +
  'with lively but restrained dialogue.';

// Bij heel korte tekst ('Ja.', 'Hoofdstuk 4') is Gemini onbetrouwbaar; de Chirp-stem is dan ook sneller
const GEMINI_MIN_CHARS = 40;

/* Duur van ogg/opus in seconden: de tijdstempel (48 kHz) van de laatste ogg-pagina. */
function oggSeconds(buf) {
  const at = buf.lastIndexOf('OggS');
  return at < 0 || at + 14 > buf.length ? 0 : Number(buf.readBigInt64LE(at + 6)) / 48000;
}
/* Past de duur bij de tekst? Te kort = afgebroken, te lang = er is iets bij verzonnen. */
function plausible(seconds, chars) { return seconds > chars / 25 && seconds < 2.5 + chars / 9; }

function list(v) { return String(v || '').split(',').map(s => s.trim()).filter(Boolean); }

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

/* ---------- gebruiker controleren ---------- */
const tokenCache = new Map(); // token -> { email, exp }

async function checkUser(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
  if (!m) throw httpError(401, 'Niet ingelogd');
  const token = m[1];
  const hit = tokenCache.get(token);
  if (hit && hit.exp > Date.now()) return hit.email;

  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token));
  if (!r.ok) throw httpError(401, 'Google-sessie verlopen');
  const info = await r.json();
  const email = String(info.email || '').toLowerCase();
  if (info.aud !== CLIENT_ID && info.azp !== CLIENT_ID) throw httpError(403, 'Onbekende app');
  if (info.email_verified !== 'true' && info.email_verified !== true) throw httpError(403, 'E-mailadres niet bevestigd');
  if (!ALLOWED_EMAILS.includes(email)) throw httpError(403, 'Geen toegang tot voorlezen');

  const exp = Date.now() + Math.min(Number(info.expires_in) || 300, 3600) * 1000;
  tokenCache.set(token, { email, exp });
  if (tokenCache.size > 200) for (const [k, v] of tokenCache) if (v.exp < Date.now()) tokenCache.delete(k);
  return email;
}

/* ---------- dagelijkse limiet (vangnet naast de budgetwaarschuwing) ---------- */
let usage = { day: '', chars: 0 };
function spend(n) {
  const day = new Date().toISOString().slice(0, 10);
  if (usage.day !== day) usage = { day, chars: 0 };
  if (usage.chars + n > DAILY_CHAR_LIMIT) throw httpError(429, 'Daglimiet voor voorlezen bereikt');
  usage.chars += n;
}

/* ---------- Google Text-to-Speech ---------- */
async function google(path, body) {
  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  const r = await fetch(TTS + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw httpError(r.status === 400 ? 400 : 502, (data.error && data.error.message) || 'Text-to-Speech gaf een fout');
  return data;
}

let voicesCache = null;
async function voices() {
  if (voicesCache && voicesCache.exp > Date.now()) return voicesCache.list;
  const data = await google('/voices?languageCode=' + LANG);
  const gemini = Object.entries(GEMINI_VOICES).map(([n, gender]) => ({ name: 'Gemini-' + n, gender, type: 'Gemini' }));
  const out = (data.voices || [])
    .filter(v => (v.languageCodes || []).includes(LANG))
    .map(v => ({ name: v.name, gender: v.ssmlGender, type: voiceType(v.name) }))
    .sort((a, b) => rank(a.type) - rank(b.type) || a.name.localeCompare(b.name));
  const all = [...gemini, ...out];
  voicesCache = { list: all, exp: Date.now() + 6 * 3600 * 1000 };
  return all;
}
function voiceType(name) {
  if (/Chirp3-HD|Chirp-HD/i.test(name)) return 'Chirp HD';
  if (/Wavenet/i.test(name)) return 'WaveNet';
  if (/Neural2/i.test(name)) return 'Neural2';
  if (/Standard/i.test(name)) return 'Standaard';
  return 'Overig';
}
function rank(t) { return ['Chirp HD', 'WaveNet', 'Neural2', 'Standaard', 'Overig'].indexOf(t); }

async function synthesize({ text, voice, encoding }) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  voice = String(voice || '');
  encoding = encoding === 'MP3' ? 'MP3' : 'OGG_OPUS';
  if (!text) throw httpError(400, 'Geen tekst');
  if (text.length > MAX_TEXT) throw httpError(400, 'Tekst te lang (max ' + MAX_TEXT + ' tekens)');
  const gem = /^Gemini-([A-Za-z]+)$/.exec(voice);
  if (gem ? !Object.hasOwn(GEMINI_VOICES, gem[1]) : !/^nl-NL-[A-Za-z0-9-]+$/.test(voice)) throw httpError(400, 'Ongeldige stem');
  spend(text.length);
  const type = encoding === 'MP3' ? 'audio/mpeg' : 'audio/ogg';
  if (gem) {
    for (let i = 0; i < 2 && text.length >= GEMINI_MIN_CHARS; i++) {
      try {
        const data = await google('/text:synthesize', {
          input: { text, prompt: GEMINI_PROMPT },
          voice: { languageCode: LANG, name: gem[1], modelName: GEMINI_MODEL },
          audioConfig: { audioEncoding: encoding },
        });
        const audio = Buffer.from(data.audioContent || '', 'base64');
        if (encoding === 'MP3' ? audio.length : plausible(oggSeconds(audio), text.length)) return { audio, type, engine: 'gemini' };
        console.warn('Gemini poging', i + 1, 'afgekeurd:', oggSeconds(audio).toFixed(1) + 's bij', text.length, 'tekens');
      } catch (e) { console.warn('Gemini poging', i + 1, 'mislukt:', e.message); }
    }
    voice = LANG + '-Chirp3-HD-' + gem[1];
  }
  const data = await google('/text:synthesize', {
    input: { text },
    voice: { languageCode: LANG, name: voice },
    audioConfig: { audioEncoding: encoding },
  });
  return { audio: Buffer.from(data.audioContent, 'base64'), type, engine: gem ? 'vangnet' : 'google' };
}

/* ---------- HTTP ---------- */
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

functions.http('tts', async (req, res) => {
  const origin = req.get('origin');
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return res.status(403).json({ error: 'Onbekende herkomst' });

  try {
    if (!CLIENT_ID || !ALLOWED_EMAILS.length) throw httpError(500, 'Server niet ingesteld');
    await checkUser(req);
    const path = req.path.replace(/\/+$/, '');
    if (req.method === 'GET' && path === '/voices') {
      res.set('Cache-Control', 'private, max-age=3600');
      return res.json({ voices: await voices() });
    }
    if (req.method === 'POST' && path === '/synthesize') {
      const { audio, type, engine } = await synthesize(req.body || {});
      res.set('Content-Type', type);
      res.set('X-Voice-Engine', engine);
      res.set('Cache-Control', 'private, max-age=31536000, immutable');
      return res.send(audio);
    }
    throw httpError(404, 'Onbekende route');
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    res.status(status).json({ error: e.message || 'Fout' });
  }
});
