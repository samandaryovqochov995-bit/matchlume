'use strict';
/*
 * Matchlume server — zero dependencies, Node.js >= 22.13
 * Live scores (API-Sports), tournament directory (TheSportsDB), news (publisher RSS),
 * accounts with secure sessions, human verification and security headers.
 * Start:  node server.js      (settings in .env — see .env.example)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

/* ---------- config ---------- */
(function loadEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();
const env = (k, d) => (process.env[k] ?? d);
const CFG = {
  port: +env('PORT', 8080),
  host: env('HOST', '0.0.0.0'),
  trustProxy: env('TRUST_PROXY', '0') === '1',
  secure: env('COOKIE_SECURE', '1') === '1',
  apiSportsKey: env('APISPORTS_KEY', ''),
  scoresTtl: +env('SCORES_TTL', 600) * 1000,
  tsdbKey: env('THESPORTSDB_KEY', '123'),
  turnstileSite: env('TURNSTILE_SITE_KEY', ''),
  turnstileSecret: env('TURNSTILE_SECRET', ''),
  powBits: +env('POW_BITS', 16),
  newsTtl: +env('NEWS_TTL', 300) * 1000,
  adsOrigins: env('ADS_ORIGINS', ''),
  dataDir: path.join(__dirname, 'data'),
  publicDir: path.join(__dirname, 'public'),
};
const DEFAULT_FEEDS = 'ESPN|https://www.espn.com/espn/rss/news,Sky Sports|https://www.skysports.com/rss/12040';
fs.mkdirSync(CFG.dataDir, { recursive: true, mode: 0o700 });

const SECRET = (() => {
  if (env('SESSION_SECRET', '')) return Buffer.from(env('SESSION_SECRET'));
  const f = path.join(CFG.dataDir, 'secret.key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(f, 'utf8').trim());
})();

/* ---------- database ---------- */
const db = new DatabaseSync(path.join(CFG.dataDir, 'matchlume.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);`);
const Q = {
  userByEmail: db.prepare('SELECT * FROM users WHERE email=?'),
  userById: db.prepare('SELECT * FROM users WHERE id=?'),
  addUser: db.prepare('INSERT INTO users(email,name,pass,settings,created) VALUES(?,?,?,?,?)'),
  setFail: db.prepare('UPDATE users SET failed=?, locked_until=? WHERE id=?'),
  setProfile: db.prepare('UPDATE users SET name=?, settings=? WHERE id=?'),
  setPass: db.prepare('UPDATE users SET pass=? WHERE id=?'),
  delUser: db.prepare('DELETE FROM users WHERE id=?'),
  addSess: db.prepare('INSERT INTO sessions(token_hash,user_id,created,expires) VALUES(?,?,?,?)'),
  getSess: db.prepare('SELECT * FROM sessions WHERE token_hash=? AND expires>?'),
  delSess: db.prepare('DELETE FROM sessions WHERE token_hash=?'),
  delUserSess: db.prepare('DELETE FROM sessions WHERE user_id=?'),
  gcSess: db.prepare('DELETE FROM sessions WHERE expires<?'),
};
setInterval(() => Q.gcSess.run(Date.now()), 3600e3).unref();

/* ---------- crypto helpers ---------- */
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function hashPassword(pw) {
  return new Promise((res, rej) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(`s1$${salt.toString('base64')}$${k.toString('base64')}`));
  });
}
function verifyPassword(pw, stored) {
  return new Promise(res => {
    const [v, s, h] = String(stored).split('$');
    if (v !== 's1') return res(false);
    crypto.scrypt(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 }, (e, k) => res(!e && crypto.timingSafeEqual(k, Buffer.from(h, 'base64'))));
  });
}
const DUMMY_HASH = 's1$' + Buffer.alloc(16).toString('base64') + '$' + Buffer.alloc(64).toString('base64');

/* ---------- rate limiting ---------- */
const buckets = new Map();
function limited(key, max, perMs) {
  const now = Date.now(); let b = buckets.get(key);
  if (!b || now - b.t > perMs) { b = { t: now, n: 0 }; buckets.set(key, b); }
  return ++b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.t > 3600e3) buckets.delete(k); }, 600e3).unref();

/* ---------- human verification ---------- */
const usedPow = new Map();
setInterval(() => { const now = Date.now(); for (const [k, exp] of usedPow) if (exp < now) usedPow.delete(k); }, 60e3).unref();
function powChallenge() {
  const c = crypto.randomBytes(16).toString('hex'), exp = Date.now() + 10 * 60e3, bits = CFG.powBits;
  return { type: 'pow', challenge: c, exp, bits, sig: hmac(`${c}|${exp}|${bits}`) };
}
function leadingZeroBits(hex) {
  let n = 0;
  for (const ch of hex) { const v = parseInt(ch, 16); if (v === 0) { n += 4; continue; } n += Math.clz32(v) - 28; break; }
  return n;
}
async function verifyHuman(h, ip) {
  if (!h || typeof h !== 'object') return false;
  if (CFG.turnstileSecret) {
    if (typeof h.token !== 'string' || h.token.length > 4096) return false;
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', body: new URLSearchParams({ secret: CFG.turnstileSecret, response: h.token, remoteip: ip }), signal: AbortSignal.timeout(8000) });
      return (await r.json()).success === true;
    } catch { return false; }
  }
  const { challenge, exp, bits, sig, nonce } = h;
  if (![challenge, sig, nonce].every(x => typeof x === 'string' && x.length < 200)) return false;
  if (+exp < Date.now() || +bits !== CFG.powBits || !safeEq(sig, hmac(`${challenge}|${+exp}|${+bits}`))) return false;
  if (usedPow.has(challenge)) return false;
  if (leadingZeroBits(sha256(challenge + nonce)) < CFG.powBits) return false;
  usedPow.set(challenge, +exp);
  return true;
}

/* ---------- HTTP helpers ---------- */
function csp() {
  const ts = CFG.turnstileSite ? ' https://challenges.cloudflare.com' : '';
  const ads = CFG.adsOrigins ? ' ' + CFG.adsOrigins.split(',').map(s => s.trim()).filter(Boolean).join(' ') : '';
  return [`default-src 'self'`, `script-src 'self'${ts}${ads}`, `style-src 'self' https://fonts.googleapis.com`, `font-src https://fonts.gstatic.com`,
    `img-src 'self' data: https:`, `connect-src 'self'${ads}`, `frame-src${ts}${ads || (ts ? '' : " 'none'")}`, `frame-ancestors 'none'`,
    `base-uri 'none'`, `form-action 'self'`, `object-src 'none'`, `manifest-src 'self'`, `worker-src 'self'`].join('; ') + (CFG.secure ? '; upgrade-insecure-requests' : '');
}
function baseHeaders(res) {
  res.setHeader('Content-Security-Policy', csp());
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (CFG.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function json(res, code, obj, extra = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}
function cookies(req) {
  const o = {};
  for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return o;
}
function setCookie(res, name, val, { maxAge, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(val)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (CFG.secure) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [...[].concat(prev), parts.join('; ')]);
}
function clientIp(req) {
  if (CFG.trustProxy) { const f = (req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f; }
  return req.socket.remoteAddress || '?';
}
function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return reject(Object.assign(new Error('type'), { code: 415 }));
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('big'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('json'), { code: 400 })); } });
    req.on('error', reject);
  });
}

/* ---------- sessions ---------- */
const SESSION_DAYS = 30;
function currentUser(req) {
  const tok = cookies(req).ml_sid;
  if (!tok || tok.length !== 64) return null;
  const s = Q.getSess.get(sha256(tok), Date.now());
  return s ? Q.userById.get(s.user_id) : null;
}
function startSession(res, userId) {
  const tok = crypto.randomBytes(32).toString('hex');
  Q.addSess.run(sha256(tok), userId, Date.now(), Date.now() + SESSION_DAYS * 864e5);
  setCookie(res, 'ml_sid', tok, { maxAge: SESSION_DAYS * 86400 });
}
const publicUser = u => u && ({ id: u.id, email: u.email, name: u.name, created: u.created, settings: safeParse(u.settings) });
const safeParse = s => { try { return JSON.parse(s); } catch { return {}; } };

/* ---------- validation ---------- */
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60);
function cleanSettings(s) {
  const o = {}; if (!s || typeof s !== 'object') return o;
  if (/^[a-z]{2}$/.test(s.lang)) o.lang = s.lang;
  if (['light', 'dark', 'auto'].includes(s.theme)) o.theme = s.theme;
  if (SPORTS[s.sport]) o.sport = s.sport;
  if (typeof s.h24 === 'boolean') o.h24 = s.h24;
  if (Array.isArray(s.favLeagues)) o.favLeagues = s.favLeagues.filter(x => typeof x === 'string').map(x => x.slice(0, 80)).slice(0, 50);
  return o;
}
const passOk = p => typeof p === 'string' && p.length >= 8 && p.length <= 200 && /[A-Za-z]/.test(p) && /\d/.test(p);

/* ---------- live data: API-Sports ---------- */
const SPORTS = {
  football: { host: 'v3.football.api-sports.io', path: d => `fixtures?date=${d}`, live: 'fixtures?live=all' },
  basketball: { host: 'v1.basketball.api-sports.io', path: d => `games?date=${d}` },
  hockey: { host: 'v1.hockey.api-sports.io', path: d => `games?date=${d}` },
  volleyball: { host: 'v1.volleyball.api-sports.io', path: d => `games?date=${d}` },
  handball: { host: 'v1.handball.api-sports.io', path: d => `games?date=${d}` },
  rugby: { host: 'v1.rugby.api-sports.io', path: d => `games?date=${d}` },
  baseball: { host: 'v1.baseball.api-sports.io', path: d => `games?date=${d}` },
  americanfootball: { host: 'v1.american-football.api-sports.io', path: d => `games?date=${d}` },
};
const CODE = { football: 'fb', basketball: 'bk', hockey: 'hk', volleyball: 'vb', handball: 'hb', rugby: 'rg', baseball: 'bs', americanfootball: 'af' };
const CODE_SPORT = Object.fromEntries(Object.entries(CODE).map(([k, v]) => [v, k]));
const PRE = new Set(['NS', 'TBD', 'TBA']);
const POST = new Set(['FT', 'AET', 'PEN', 'AOT', 'AP', 'AWD', 'WO', 'CANC', 'ABD', 'PST', 'POST', 'AW', 'SUSP']);
const num = v => (typeof v === 'number' ? v : (v && typeof v.total === 'number' ? v.total : null));
function normalize(sport, x) {
  if (sport === 'football') {
    const st = x.fixture?.status || {};
    return { id: `fb-${x.fixture?.id}`, sport, league: x.league?.name || '', country: x.league?.country || '', leagueLogo: x.league?.logo || '',
      home: x.teams?.home?.name || '', away: x.teams?.away?.name || '', homeLogo: x.teams?.home?.logo || '', awayLogo: x.teams?.away?.logo || '',
      hs: x.goals?.home ?? null, as: x.goals?.away ?? null, short: st.short || '', elapsed: st.elapsed ?? null, start: x.fixture?.date || '',
      state: PRE.has(st.short) ? 'pre' : POST.has(st.short) ? 'post' : 'live' };
  }
  const st = x.status || {};
  return { id: `${CODE[sport]}-${x.id}`, sport, league: x.league?.name || '', country: x.country?.name || x.league?.country?.name || '', leagueLogo: x.league?.logo || '',
    home: x.teams?.home?.name || '', away: x.teams?.away?.name || '', homeLogo: x.teams?.home?.logo || '', awayLogo: x.teams?.away?.logo || '',
    hs: num(x.scores?.home), as: num(x.scores?.away), short: st.short || '', elapsed: st.timer ?? null, start: x.date || '',
    state: PRE.has(st.short) ? 'pre' : POST.has(st.short) ? 'post' : 'live' };
}
const cache = new Map();
async function cached(key, ttl, fn) {
  const c = cache.get(key), now = Date.now();
  if (c && now - c.t < ttl) return c.v;
  if (c && c.p) return c.p;
  const p = fn().then(v => { cache.set(key, { t: Date.now(), v }); return v; })
    .catch(e => { if (c) { cache.set(key, { t: c.t, v: c.v }); return c.v; } cache.delete(key); throw e; });
  cache.set(key, { t: c ? c.t : 0, v: c?.v, p });
  return p;
}
async function apiSports(sport, query) {
  const s = SPORTS[sport];
  const r = await fetch(`https://${s.host}/${query}`, { headers: { 'x-apisports-key': CFG.apiSportsKey }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('upstream ' + r.status);
  const j = await r.json();
  const errs = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
  if (errs) throw new Error('upstream: ' + JSON.stringify(j.errors).slice(0, 200));
  return (j.response || []).map(x => normalize(sport, x));
}
const todayUTC = () => new Date().toISOString().slice(0, 10);
function periodsOf(x) {
  const out = [];
  if (x.periods && typeof x.periods === 'object') {
    for (const [k, v] of Object.entries(x.periods)) {
      if (v == null) continue;
      if (typeof v === 'string' && /^\d+-\d+$/.test(v)) { const [h, a] = v.split('-'); out.push({ name: k, h: +h, a: +a }); }
      else if (typeof v === 'object' && (v.home != null || v.away != null)) out.push({ name: k, h: v.home, a: v.away });
    }
  }
  const hs = x.scores?.home, as = x.scores?.away;
  if (!out.length && hs && typeof hs === 'object') {
    for (const k of Object.keys(hs)) { if (k === 'total' || hs[k] == null) continue; if (typeof hs[k] === 'number') out.push({ name: k, h: hs[k], a: as?.[k] ?? null }); }
    if (Array.isArray(hs.innings)) hs.innings.forEach((v, i) => out.push({ name: String(i + 1), h: v, a: as?.innings?.[i] ?? null }));
  }
  return out.slice(0, 20);
}
function detailOf(sport, x) {
  const base = normalize(sport, x);
  if (sport !== 'football') return { ...base, venue: x.venue || x.arena?.name || '', periods: periodsOf(x), events: [], stats: [], lineups: [] };
  const hid = x.teams?.home?.id;
  const side = id => (id === hid ? 'h' : 'a');
  const stats = new Map();
  (x.statistics || []).forEach(t => (t.statistics || []).forEach(st => {
    if (!stats.has(st.type)) stats.set(st.type, [null, null]);
    stats.get(st.type)[side(t.team?.id) === 'h' ? 0 : 1] = st.value;
  }));
  const pl = p => ({ n: p.player?.number ?? '', name: p.player?.name || '', pos: p.player?.pos || '' });
  return { ...base, venue: [x.fixture?.venue?.name, x.fixture?.venue?.city].filter(Boolean).join(', '), referee: x.fixture?.referee || '',
    ht: x.score?.halftime || null,
    events: (x.events || []).map(e => ({ min: e.time?.elapsed ?? null, extra: e.time?.extra ?? null, side: side(e.team?.id), type: e.type || '', detail: e.detail || '', player: e.player?.name || '', assist: e.assist?.name || '' })),
    stats: [...stats].map(([type, [h, a]]) => ({ type, h, a })),
    lineups: (x.lineups || []).map(l => ({ side: side(l.team?.id), formation: l.formation || '', coach: l.coach?.name || '', xi: (l.startXI || []).map(pl), subs: (l.substitutes || []).map(pl) })),
    periods: [] };
}
const matchCache = new Map();
async function getMatch(sport, id) {
  const key = sport + ':' + id, c = matchCache.get(key), now = Date.now();
  if (c) {
    const ttl = c.v.state === 'post' ? 24 * 3600e3 : c.v.state === 'pre' ? 30 * 60e3 : Math.max(60e3, CFG.scoresTtl);
    if (now - c.t < ttl) return c;
  }
  const q = sport === 'football' ? `fixtures?id=${id}` : `games?id=${id}`;
  const r = await fetch(`https://${SPORTS[sport].host}/${q}`, { headers: { 'x-apisports-key': CFG.apiSportsKey }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) { if (c) return c; throw new Error('upstream ' + r.status); }
  const j = await r.json();
  const errs = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
  if (errs || !j.response?.length) { if (c) return c; throw Object.assign(new Error('not found'), { nf: !errs }); }
  const v = detailOf(sport, j.response[0]);
  const entry = { t: now, v };
  matchCache.set(key, entry);
  if (matchCache.size > 2000) matchCache.delete(matchCache.keys().next().value);
  return entry;
}
async function getScores(sport, date, live) {
  if (live && sport === 'football') return cached('live:football', CFG.scoresTtl, () => apiSports('football', SPORTS.football.live));
  const items = await cached(`d:${sport}:${date}`, date === todayUTC() ? CFG.scoresTtl : CFG.scoresTtl * 6, () => apiSports(sport, SPORTS[sport].path(date)));
  return live ? items.filter(i => i.state === 'live') : items;
}

/* ---------- tournaments: TheSportsDB ---------- */
async function getLeagues() {
  return cached('leagues', 24 * 3600e3, async () => {
    const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(CFG.tsdbKey)}/all_leagues.php`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('tsdb ' + r.status);
    const j = await r.json();
    return (j.leagues || []).map(l => ({ id: l.idLeague, name: l.strLeague, sport: l.strSport, alt: l.strLeagueAlternate || '' }));
  });
}

/* ---------- news: publisher RSS (headline + short summary + link only) ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
const text = s => decode(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (blk, t) => { const m = blk.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i')); return m ? m[1] : ''; };
function parseFeed(xml, source) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks.slice(0, 40)) {
    let link = text(tag(b, 'link'));
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? decode(m[1]) : ''; }
    if (!/^https:\/\//.test(link)) continue;
    const enc = (b.match(/<enclosure[^>]*>/gi) || []).find(e => /type="image/i.test(e)) || '';
    const img = (b.match(/<media:thumbnail[^>]*url="([^"]+)"/i) || b.match(/<media:content[^>]*url="([^"]+)"/i) || enc.match(/url="([^"]+)"/i) || [])[1];
    const date = Date.parse(text(tag(b, 'pubDate')) || text(tag(b, 'updated')) || text(tag(b, 'published'))) || 0;
    const summary = text(tag(b, 'description') || tag(b, 'summary'));
    items.push({ title: text(tag(b, 'title')).slice(0, 200), link, summary: summary.length > 220 ? summary.slice(0, 217) + '…' : summary,
      image: img && /^https:\/\//.test(decode(img)) ? decode(img) : '', date, source });
  }
  return items;
}
async function fetchText(url, limit = 3 * 1024 * 1024) {
  const r = await fetch(url, { headers: { 'User-Agent': 'MatchlumeBot/1.0 (+news headlines)' }, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('feed ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > limit) throw new Error('feed too large');
  return buf.toString('utf8');
}
function feedsFor(lang) {
  const raw = env('NEWS_FEEDS_' + lang.toUpperCase(), '') || env('NEWS_FEEDS', '') || DEFAULT_FEEDS;
  return raw.split(',').map(s => s.split('|')).filter(p => p.length === 2 && /^https:\/\//.test(p[1].trim())).map(([n, u]) => ({ name: n.trim().slice(0, 40), url: u.trim() }));
}
async function getNews(lang) {
  const feeds = feedsFor(lang);
  return cached('news:' + feeds.map(f => f.url).join(), CFG.newsTtl, async () => {
    const res = await Promise.allSettled(feeds.map(async f => parseFeed(await fetchText(f.url), f.name)));
    const all = res.flatMap(r => r.status === 'fulfilled' ? r.value : []);
    if (!all.length) throw new Error('no feeds reachable');
    const seen = new Set();
    return all.filter(i => !seen.has(i.link) && seen.add(i.link)).sort((a, b) => b.date - a.date).slice(0, 80);
  });
}

/* ---------- server-sent events (real-time push) ---------- */
const streams = new Set();
function push(event, data) { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const s of streams) s.write(msg); }
setInterval(async () => {
  if (!streams.size) return;
  if (CFG.apiSportsKey) { try { push('live', { updated: Date.now(), items: await getScores('football', todayUTC(), true) }); } catch {} }
  for (const s of streams) s.write(': ping\n\n');
}, Math.max(15000, Math.min(CFG.scoresTtl, 60000))).unref();

/* ---------- routes ---------- */
async function api(req, res, url) {
  const ip = clientIp(req), p = url.pathname, m = req.method;
  if (limited('all:' + ip, 240, 60e3)) return json(res, 429, { error: 'rate' }, { 'Retry-After': '60' });
  const ck = cookies(req);

  if (m !== 'GET' && m !== 'HEAD') {
    const origin = req.headers.origin;
    let oh = null; try { oh = origin ? new URL(origin).host : null; } catch { oh = 'bad'; }
    if (origin && oh !== req.headers.host) return json(res, 403, { error: 'origin' });
    if (!ck.ml_csrf || !safeEq(ck.ml_csrf, req.headers['x-csrf-token'] || '')) return json(res, 403, { error: 'csrf' });
  }

  if (p === '/api/config' && m === 'GET') {
    let csrf = ck.ml_csrf;
    if (!csrf || csrf.length !== 64) { csrf = crypto.randomBytes(32).toString('hex'); setCookie(res, 'ml_csrf', csrf, { httpOnly: false }); }
    return json(res, 200, { csrf, human: CFG.turnstileSite ? { type: 'turnstile', siteKey: CFG.turnstileSite } : { type: 'pow' },
      scores: !!CFG.apiSportsKey, sports: Object.keys(SPORTS), user: publicUser(currentUser(req)) });
  }
  if (p === '/api/human' && m === 'GET') {
    if (limited('human:' + ip, 30, 60e3)) return json(res, 429, { error: 'rate' });
    return json(res, 200, CFG.turnstileSite ? { type: 'turnstile', siteKey: CFG.turnstileSite } : powChallenge());
  }
  if (p === '/api/register' && m === 'POST') {
    if (limited('auth:' + ip, 10, 60e3)) return json(res, 429, { error: 'rate' });
    const b = await readJson(req);
    if (b.website) return json(res, 400, { error: 'human' });
    if (!(await verifyHuman(b.human, ip))) return json(res, 400, { error: 'human' });
    const email = String(b.email || '').trim().toLowerCase(), name = cleanName(b.name);
    if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'email' });
    if (!passOk(b.password)) return json(res, 400, { error: 'password' });
    if (!name) return json(res, 400, { error: 'name' });
    if (Q.userByEmail.get(email)) { await hashPassword(b.password); return json(res, 409, { error: 'exists' }); }
    const r = Q.addUser.run(email, name, await hashPassword(b.password), JSON.stringify(cleanSettings(b.settings)), Date.now());
    startSession(res, Number(r.lastInsertRowid));
    return json(res, 201, { user: publicUser(Q.userById.get(Number(r.lastInsertRowid))) });
  }
  if (p === '/api/login' && m === 'POST') {
    if (limited('auth:' + ip, 10, 60e3)) return json(res, 429, { error: 'rate' });
    const b = await readJson(req);
    if (!(await verifyHuman(b.human, ip))) return json(res, 400, { error: 'human' });
    const email = String(b.email || '').trim().toLowerCase();
    if (limited('login:' + email, 20, 3600e3)) return json(res, 429, { error: 'rate' });
    const u = Q.userByEmail.get(email);
    if (u && u.locked_until > Date.now()) return json(res, 423, { error: 'locked', until: u.locked_until });
    const ok = await verifyPassword(String(b.password || ''), u ? u.pass : DUMMY_HASH);
    if (!u || !ok) {
      if (u) { const f = u.failed + 1; Q.setFail.run(f >= 5 ? 0 : f, f >= 5 ? Date.now() + 15 * 60e3 : 0, u.id); }
      return json(res, 401, { error: 'creds' });
    }
    Q.setFail.run(0, 0, u.id);
    startSession(res, u.id);
    return json(res, 200, { user: publicUser(u) });
  }
  if (p === '/api/logout' && m === 'POST') {
    if (ck.ml_sid) Q.delSess.run(sha256(ck.ml_sid));
    setCookie(res, 'ml_sid', '', { maxAge: 0 });
    return json(res, 200, { ok: true });
  }

  if (p.startsWith('/api/me')) {
    const u = currentUser(req);
    if (!u) return json(res, 401, { error: 'auth' });
    if (p === '/api/me' && m === 'GET') return json(res, 200, { user: publicUser(u) });
    if (p === '/api/me' && m === 'POST') {
      const b = await readJson(req);
      const name = b.name !== undefined ? cleanName(b.name) : u.name;
      if (!name) return json(res, 400, { error: 'name' });
      const settings = { ...safeParse(u.settings), ...cleanSettings(b.settings) };
      Q.setProfile.run(name, JSON.stringify(settings), u.id);
      return json(res, 200, { user: publicUser(Q.userById.get(u.id)) });
    }
    if (p === '/api/me/password' && m === 'POST') {
      if (limited('pw:' + u.id, 5, 15 * 60e3)) return json(res, 429, { error: 'rate' });
      const b = await readJson(req);
      if (!(await verifyPassword(String(b.current || ''), u.pass))) return json(res, 401, { error: 'creds' });
      if (!passOk(b.next)) return json(res, 400, { error: 'password' });
      Q.setPass.run(await hashPassword(b.next), u.id);
      Q.delUserSess.run(u.id);
      startSession(res, u.id);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/me/logout-all' && m === 'POST') { Q.delUserSess.run(u.id); setCookie(res, 'ml_sid', '', { maxAge: 0 }); return json(res, 200, { ok: true }); }
    if (p === '/api/me/delete' && m === 'POST') {
      const b = await readJson(req);
      if (!(await verifyPassword(String(b.password || ''), u.pass))) return json(res, 401, { error: 'creds' });
      Q.delUserSess.run(u.id); Q.delUser.run(u.id); setCookie(res, 'ml_sid', '', { maxAge: 0 });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not_found' });
  }

  if (p === '/api/scores' && m === 'GET') {
    const sport = url.searchParams.get('sport') || 'football';
    const date = url.searchParams.get('date') || todayUTC();
    const live = url.searchParams.get('live') === '1';
    if (!SPORTS[sport] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 400, { error: 'params' });
    if (!CFG.apiSportsKey) return json(res, 503, { error: 'no_key' });
    try { const items = await getScores(sport, date, live); return json(res, 200, { provider: 'API-Sports', updated: cache.get(live && sport === 'football' ? 'live:football' : `d:${sport}:${date}`)?.t || Date.now(), items: items.slice(0, 500) }); }
    catch (e) { console.error('[scores]', e.message); return json(res, 502, { error: 'upstream' }); }
  }
  if (p === '/api/match' && m === 'GET') {
    const mm = /^([a-z]{2})-(\d{1,12})$/.exec(url.searchParams.get('id') || '');
    if (!mm || !CODE_SPORT[mm[1]]) return json(res, 400, { error: 'params' });
    if (!CFG.apiSportsKey) return json(res, 503, { error: 'no_key' });
    try { const e = await getMatch(CODE_SPORT[mm[1]], mm[2]); return json(res, 200, { provider: 'API-Sports', updated: e.t, item: e.v }); }
    catch (e) { if (e.nf) return json(res, 404, { error: 'not_found' }); console.error('[match]', e.message); return json(res, 502, { error: 'upstream' }); }
  }
  if (p === '/api/leagues' && m === 'GET') {
    try { return json(res, 200, { provider: 'TheSportsDB', items: await getLeagues() }); }
    catch (e) { console.error('[leagues]', e.message); return json(res, 502, { error: 'upstream' }); }
  }
  if (p === '/api/news' && m === 'GET') {
    const lang = /^[a-z]{2}$/.test(url.searchParams.get('lang') || '') ? url.searchParams.get('lang') : 'en';
    try { return json(res, 200, { items: await getNews(lang) }); }
    catch (e) { console.error('[news]', e.message); return json(res, 502, { error: 'upstream' }); }
  }
  if (p === '/api/stream' && m === 'GET') {
    if (streams.size > 5000 || limited('sse:' + ip, 20, 60e3)) return json(res, 429, { error: 'rate' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 15000\n\n');
    streams.add(res); req.on('close', () => streams.delete(res));
    return;
  }
  return json(res, 404, { error: 'not_found' });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
const FLAT = !fs.existsSync(CFG.publicDir);
const FLAT_ALLOW = new Set(['index.html', 'app.css', 'app.js', 'i18n.js', 'sw.js', 'manifest.webmanifest', 'offline.html',
  'icon-192.png', 'icon-512.png', 'maskable-512.png', 'apple-touch-icon.png']);
function serveStatic(req, res, url) {
  let rel; try { rel = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'bad' }); }
  if (rel.endsWith('/')) rel += 'index.html';
  let file;
  if (FLAT) {
    // Flat layout (all files next to server.js, e.g. uploaded from a phone): serve only an explicit allowlist
    const name = path.basename(rel);
    if (!FLAT_ALLOW.has(name)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    file = path.join(__dirname, name);
  } else {
    file = path.normalize(path.join(CFG.publicDir, rel));
    if (!file.startsWith(CFG.publicDir + path.sep) || rel.includes('\0')) return json(res, 403, { error: 'forbidden' });
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    const ext = path.extname(file);
    const noCache = ext === '.html' || rel === '/sw.js' || ext === '.webmanifest';
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  baseHeaders(res);
  let url; try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400); return res.end(); }
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) json(res, e.code && e.code >= 400 && e.code < 500 ? e.code : 500, { error: e.code ? 'bad_request' : 'server' });
    if (!e.code) console.error('[error]', e);
  }
});
server.headersTimeout = 15000; server.requestTimeout = 20000; server.keepAliveTimeout = 5000;
server.listen(CFG.port, CFG.host, () => console.log(`Matchlume on http://${CFG.host}:${CFG.port}  scores:${CFG.apiSportsKey ? 'on' : 'demo'}  human:${CFG.turnstileSite ? 'turnstile' : 'pow'}`));
process.on('unhandledRejection', e => console.error('[unhandled]', e));
