'use strict';
{
const I = window.I18N, LANGS = Object.keys(I);
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => (/^https:\/\//i.test(String(u || '')) ? esc(u) : '');
const store = {
  get(k, d) { try { const v = localStorage.getItem('ml_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ml_' + k, JSON.stringify(v)); } catch {} }
};
const CODE = { football: 'fb', basketball: 'bk', hockey: 'hk', volleyball: 'vb', handball: 'hb', rugby: 'rg', baseball: 'bs', americanfootball: 'af' };
const SPORTS = ['football', 'basketball', 'hockey', 'volleyball', 'handball', 'rugby', 'baseball', 'americanfootball'];
const navLang = (navigator.language || 'en').slice(0, 2);
const S = Object.assign({ lang: I[navLang] ? navLang : 'en', theme: 'auto', sport: 'football', h24: true, favLeagues: [] }, store.get('settings', {}));
const seen = new Map();
const st = { cfg: null, csrf: '', user: null, server: false, route: 'live', dayOff: 0, sport: S.sport, leagueFilter: '', newsSrc: 'all', leaguesQ: '', leaguesSport: 'all', timer: 0, es: null, deferredInstall: null };
const T = k => (I[S.lang] && I[S.lang][k]) ?? I.en[k] ?? k;

/* ---------- api ---------- */
function cookie(n) { const m = document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; }
async function api(path, body) {
  const o = { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.headers['X-CSRF-Token'] = cookie('ml_csrf') || st.csrf; o.body = JSON.stringify(body); }
  const r = await fetch(path, o);
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(j.error || 'http'), { code: j.error || 'server', status: r.status });
  return j;
}
const ERR = { email: 'e_email', password: 'e_password', name: 'e_name', creds: 'e_creds', locked: 'e_locked', exists: 'e_exists', rate: 'e_rate', human: 'e_human' };
const errText = e => T(ERR[e && e.code] || 'e_server');

/* ---------- settings ---------- */
function saveSettings(sync = true) {
  store.set('settings', S);
  if (sync && st.user) api('/api/me', { settings: { lang: S.lang, theme: S.theme, sport: S.sport, h24: S.h24, favLeagues: S.favLeagues } }).catch(() => {});
}
function applyTheme() {
  const r = document.documentElement;
  if (S.theme === 'auto') delete r.dataset.theme; else r.dataset.theme = S.theme;
  const dark = S.theme === 'dark' || (S.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('meta[name=theme-color]').content = dark ? '#060a14' : '#0a5cff';
}

/* ---------- formatting ---------- */
const locale = () => (S.lang === 'uz' ? 'uz-Latn' : S.lang);
const fmtTime = d => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: !S.h24 }).format(d);
const isoDay = off => { const d = new Date(); d.setDate(d.getDate() + off); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function ago(ms) {
  const s = Math.round((ms - Date.now()) / 1000), rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const a = Math.abs(s);
  return a < 60 ? rtf.format(s, 'second') : a < 3600 ? rtf.format(Math.round(s / 60), 'minute') : a < 86400 ? rtf.format(Math.round(s / 3600), 'hour') : rtf.format(Math.round(s / 86400), 'day');
}

/* ---------- demo data (shown only when the server has no API key or is unreachable) ---------- */
const DEMO_TEAMS = ['Northbridge', 'Riverton', 'Eastport', 'Lakeside', 'Granite City', 'Silverwood', 'Harbor Town', 'Redcliff', 'Oakvale', 'Westmoor', 'Bluefield', 'Stonehaven'];
function demoScores(sport, off, liveOnly) {
  const base = new Date(); base.setDate(base.getDate() + off); base.setHours(0, 0, 0, 0);
  const now = Date.now(), items = [];
  ['Demo League A', 'Demo League B'].forEach((lg, li) => {
    for (let i = 0; i < 4; i++) {
      const start = off === 0 ? now + (i - 1 - li) * 75 * 60e3 : base.getTime() + (13 + i * 2 + li) * 3600e3;
      const state = start > now ? 'pre' : now - start < 110 * 60e3 ? 'live' : 'post';
      const k = (i * 2 + li * 5 + sport.length) % DEMO_TEAMS.length;
      const max = sport === 'basketball' ? 110 : sport === 'americanfootball' ? 35 : sport === 'baseball' ? 9 : sport === 'handball' ? 32 : sport === 'rugby' ? 30 : 4;
      const sc = n => state === 'pre' ? null : (n * 7 + i * 3) % (max + 1);
      items.push({ id: `demo-${CODE[sport]}${off + 3}${li}${i}`, sport, league: lg, country: 'Demo', leagueLogo: '', home: DEMO_TEAMS[k], away: DEMO_TEAMS[(k + 5) % DEMO_TEAMS.length],
        homeLogo: '', awayLogo: '', hs: sc(i + 1), as: sc(i + 2), short: state === 'post' ? 'FT' : state === 'pre' ? 'NS' : '', elapsed: state === 'live' ? Math.max(1, Math.round((now - start) / 60e3)) : null, start: new Date(start).toISOString(), state });
    }
  });
  return liveOnly ? items.filter(x => x.state === 'live') : items;
}
const DEMO_LEAGUES = [['UEFA Champions League', 'Soccer'], ['English Premier League', 'Soccer'], ['Spanish La Liga', 'Soccer'], ['Italian Serie A', 'Soccer'], ['German Bundesliga', 'Soccer'], ['FIFA World Cup', 'Soccer'], ['NBA', 'Basketball'], ['EuroLeague', 'Basketball'], ['NHL', 'Ice Hockey'], ['KHL', 'Ice Hockey'], ['NFL', 'American Football'], ['MLB', 'Baseball'], ['Six Nations', 'Rugby'], ['EHF Champions League', 'Handball'], ['CEV Champions League', 'Volleyball']].map(([name, sport], i) => ({ id: 'd' + i, name, sport, alt: '' }));

/* ---------- data loaders ---------- */
async function loadScores(sport, off, live) {
  if (st.server && st.cfg && st.cfg.scores) {
    const j = await api(`/api/scores?sport=${encodeURIComponent(sport)}&date=${isoDay(off)}${live ? '&live=1' : ''}`);
    return { items: j.items, updated: j.updated, demo: false };
  }
  return { items: demoScores(sport, off, live), updated: Date.now(), demo: true };
}

/* ---------- icons ---------- */
const IC = {
  live: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4M3.5 3.5a12 12 0 0 0 0 17M20.5 3.5a12 12 0 0 1 0 17"/></svg>',
  scores: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  leagues: '<svg viewBox="0 0 24 24"><path d="M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9 17h6"/></svg>',
  news: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="15" height="16" rx="2"/><path d="M18 8h3v10a2 2 0 0 1-4 0M7 8h7M7 12h7M7 16h4"/></svg>',
  profile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="4"/><path d="M4 20.5c1.6-3.6 4.6-5.3 8-5.3s6.4 1.7 8 5.3"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 10h.1a2 2 0 1 1 0 4z"/></svg>',
  privacy: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  about: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.4 6.4 20.3l1.1-6.2L3 9.7l6.2-.9z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>'
};
const MAIN = ['live', 'scores', 'leagues', 'news', 'profile'];
const ALL = [...MAIN, 'settings', 'privacy', 'about'];

/* ---------- shell ---------- */
function renderShell() {
  const L = I[S.lang];
  document.documentElement.lang = S.lang; document.documentElement.dir = L.rtl ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i]').forEach(el => { el.textContent = T(el.dataset.i); });
  document.querySelectorAll('[data-ia]').forEach(el => el.setAttribute('aria-label', T(el.dataset.ia)));
  const link = (r, cls) => `<a href="#${r}" data-r="${r}"${st.route === r ? ' aria-current="page"' : ''}>${cls ? IC[r] : ''}<span>${esc(T('nav_' + r))}</span></a>`;
  $('#topnav').innerHTML = MAIN.slice(0, 4).map(r => link(r)).join('');
  $('#tabbar').innerHTML = MAIN.map(r => link(r, 1)).join('');
  $('#drawerNav').innerHTML = ALL.map(r => link(r, 1)).join('');
  $('#langSel').innerHTML = LANGS.map(k => `<option value="${k}"${k === S.lang ? ' selected' : ''}>${esc(I[k]._n)}</option>`).join('');
  $('#themeSeg').innerHTML = ['auto', 'light', 'dark'].map(t => `<button type="button" role="radio" data-theme="${t}" aria-checked="${S.theme === t}">${esc(T('t_' + t))}</button>`).join('');
  const av = $('#avatarTxt');
  if (st.user) { av.hidden = false; av.textContent = (st.user.name || '?').trim().charAt(0).toUpperCase(); } else av.hidden = true;
}
function setDrawer(open) {
  const d = $('#drawer');
  d.classList.toggle('open', open); $('#scrim').hidden = !open;
  d.toggleAttribute('inert', !open); d.setAttribute('aria-hidden', String(!open));
  $('#menuBtn').setAttribute('aria-expanded', String(open));
  if (open) $('#closeBtn').focus();
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }

/* ---------- views ---------- */
const V = $('#view');
const skel = n => Array.from({ length: n }, () => '<div class="skel"></div>').join('');
const demoNote = () => `<div class="notice"><b>${esc(T('demo'))}</b><span>${esc(T('demo_note'))}</span></div>`;
const sportChips = cur => `<div class="chips" role="group">${SPORTS.map(s => `<button type="button" class="chip" data-sport="${s}" aria-pressed="${s === cur}">${esc(T(s))}</button>`).join('')}</div>`;

function statusCell(m) {
  if (m.state === 'live') return `<div class="st live">${esc(m.elapsed != null ? m.elapsed + "'" : (m.short || T('live')))}</div>`;
  if (m.state === 'post') return `<div class="st">${esc(m.short === 'FT' ? T('ended') : m.short)}</div>`;
  const d = new Date(m.start);
  return `<div class="st">${isNaN(d) ? '—' : esc(fmtTime(d))}</div>`;
}
const logo = (u, cls) => (safeUrl(u) ? `<img src="${safeUrl(u)}" alt="" loading="lazy" referrerpolicy="no-referrer" width="20" height="20">` : `<${cls || 'i'}></${cls || 'i'}>`);
function matchesHtml(items) {
  for (const m of items) { seen.set(m.id, m); if (seen.size > 3000) seen.delete(seen.keys().next().value); }
  const groups = new Map();
  for (const m of items) { const k = m.league + '|' + m.country; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const keys = [...groups.keys()].sort((a, b) => {
    const fa = S.favLeagues.includes(a.split('|')[0]), fb = S.favLeagues.includes(b.split('|')[0]);
    return fa === fb ? a.localeCompare(b) : fa ? -1 : 1;
  });
  return keys.map(k => {
    const ms = groups.get(k), f = ms[0], fav = S.favLeagues.includes(f.league);
    return `<section class="league"><div class="lhead">${safeUrl(f.leagueLogo) ? `<img src="${safeUrl(f.leagueLogo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ph">${esc(f.league.charAt(0))}</span>`}
      <div><strong>${esc(f.league)}</strong><span>${esc(f.country)}</span></div>
      <button class="star" type="button" data-fav="${esc(f.league)}" aria-pressed="${fav}" aria-label="${esc(T('favs'))}">${IC.star}</button></div>
      ${ms.sort((a, b) => (a.state === 'live' ? -1 : 0) - (b.state === 'live' ? -1 : 0) || String(a.start).localeCompare(String(b.start))).map(m => {
        const hw = m.hs != null && m.as != null && m.hs > m.as, aw = m.hs != null && m.as != null && m.as > m.hs;
        return `<a class="m" href="#m-${esc(m.id)}">${statusCell(m)}<div class="teams"><div class="team${hw ? ' win' : ''}">${logo(m.homeLogo)}<span>${esc(m.home)}</span></div><div class="team${aw ? ' win' : ''}">${logo(m.awayLogo)}<span>${esc(m.away)}</span></div></div>
        <div class="sc${m.state === 'live' ? ' live' : ''}"><span>${m.hs ?? ''}</span><span>${m.as ?? ''}</span></div></a>`;
      }).join('')}</section>`;
  }).join('');
}
function updatedLine(r) { return `<div class="meta"><span class="pulse">${esc(T('updated'))} ${esc(fmtTime(new Date(r.updated)))}</span><span>${esc(T('provider'))}: ${r.demo ? esc(T('demo')) : 'API-Sports'}</span></div>`; }

async function viewLive(quiet) {
  if (!quiet) V.innerHTML = `<div class="hero"><h1>${esc(T('live_now'))}</h1><p>${esc(T('tag'))}</p></div>${sportChips(st.sport)}<div id="lv">${skel(4)}</div>`;
  try {
    const r = await loadScores(st.sport, 0, true);
    if (st.route !== 'live') return;
    $('#lv').innerHTML = (r.demo ? demoNote() : '') + updatedLine(r) + (r.items.length ? matchesHtml(r.items) : `<div class="empty">${esc(T('no_live'))}</div>`);
  } catch (e) { if (st.route === 'live') $('#lv').innerHTML = errBlock(e); }
}
async function viewScores(quiet) {
  if (!quiet) {
    const days = [-3, -2, -1, 0, 1, 2, 3].map(o => {
      const d = new Date(); d.setDate(d.getDate() + o);
      const top = o === 0 ? T('today') : o === -1 ? T('yesterday') : o === 1 ? T('tomorrow') : new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(d);
      return `<button type="button" class="date" data-day="${o}" aria-pressed="${o === st.dayOff}"><span>${esc(top)}</span><b>${d.getDate()}</b></button>`;
    }).join('');
    V.innerHTML = `${sportChips(st.sport)}<div class="dates">${days}</div>${st.leagueFilter ? `<div class="row mb10"><button class="chip" aria-pressed="true" type="button" id="clearLf">${esc(st.leagueFilter)} ✕</button></div>` : ''}<div id="sv">${skel(5)}</div>`;
  }
  try {
    const r = await loadScores(st.sport, st.dayOff, false);
    if (st.route !== 'scores') return;
    let items = r.items;
    if (st.leagueFilter) { const q = st.leagueFilter.toLowerCase(); items = items.filter(m => m.league.toLowerCase().includes(q) || q.includes(m.league.toLowerCase())); }
    $('#sv').innerHTML = (r.demo ? demoNote() : '') + updatedLine(r) + (items.length ? matchesHtml(items) : `<div class="empty">${esc(T('no_matches'))}</div>`);
  } catch (e) { if (st.route === 'scores') $('#sv').innerHTML = errBlock(e); }
}
const TSDB_MAP = { Soccer: 'football', Basketball: 'basketball', 'Ice Hockey': 'hockey', Volleyball: 'volleyball', Handball: 'handball', Rugby: 'rugby', Baseball: 'baseball', 'American Football': 'americanfootball' };
let leaguesCache = null;
async function viewLeagues() {
  V.innerHTML = `<div class="search">${IC.search}<input id="lq" type="search" placeholder="${esc(T('search_leagues'))}" value="${esc(st.leaguesQ)}" autocomplete="off"></div><div id="lsp"></div><div id="ll">${skel(6)}</div>`;
  let demo = false;
  if (!leaguesCache) {
    try { if (!st.server) throw 0; leaguesCache = (await api('/api/leagues')).items; }
    catch { leaguesCache = DEMO_LEAGUES; demo = true; }
    leaguesCache.demo = demo;
  }
  if (st.route !== 'leagues') return;
  const sports = ['all', ...new Set(leaguesCache.map(l => l.sport).filter(Boolean))].slice(0, 40);
  $('#lsp').innerHTML = `<div class="chips">${sports.map(s => `<button type="button" class="chip" data-lsport="${esc(s)}" aria-pressed="${s === st.leaguesSport}">${esc(s === 'all' ? T('all') : (TSDB_MAP[s] ? T(TSDB_MAP[s]) : s))}</button>`).join('')}</div>`;
  drawLeagues();
}
function drawLeagues() {
  const q = st.leaguesQ.trim().toLowerCase();
  const list = leaguesCache.filter(l => (st.leaguesSport === 'all' || l.sport === st.leaguesSport) && (!q || (l.name + ' ' + l.alt).toLowerCase().includes(q)));
  const shown = list.slice(0, 150);
  $('#ll').innerHTML = (leaguesCache.demo ? demoNote() : `<div class="meta"><span>${list.length}</span><span>${esc(T('provider'))}: TheSportsDB</span></div>`) +
    (shown.length ? `<div class="card p0">${shown.map(l => `<div class="lrow"><div><strong>${esc(l.name)}</strong><span class="muted small">${esc(TSDB_MAP[l.sport] ? T(TSDB_MAP[l.sport]) : l.sport)}</span></div>
    ${TSDB_MAP[l.sport] ? `<button class="btn" type="button" data-open="${esc(l.name)}" data-osport="${TSDB_MAP[l.sport]}">${esc(T('open_scores'))}</button>` : ''}</div>`).join('')}</div>` : `<div class="empty">${esc(T('no_leagues'))}</div>`);
}
async function viewNews() {
  V.innerHTML = `<div id="nsrc"></div><div id="nv"><div class="news">${skel(4)}</div></div>`;
  let items, demo = false;
  try { if (!st.server) throw 0; items = (await api('/api/news?lang=' + S.lang)).items; }
  catch (e) {
    if (st.server && e && e.status) { if (st.route === 'news') $('#nv').innerHTML = errBlock(e); return; }
    demo = true; items = Array.from({ length: 6 }, (_, i) => ({ title: `${T('demo')} — ${T('nav_news')} ${i + 1}`, link: '', summary: T('demo_note'), image: '', date: Date.now() - i * 1800e3, source: 'Demo' }));
  }
  if (st.route !== 'news') return;
  const sources = ['all', ...new Set(items.map(i => i.source))];
  if (!sources.includes(st.newsSrc)) st.newsSrc = 'all';
  $('#nsrc').innerHTML = `<div class="chips">${sources.map(s => `<button type="button" class="chip" data-src="${esc(s)}" aria-pressed="${s === st.newsSrc}">${esc(s === 'all' ? T('all') : s)}</button>`).join('')}</div>`;
  const list = items.filter(i => st.newsSrc === 'all' || i.source === st.newsSrc);
  $('#nv').innerHTML = (demo ? demoNote() : '') + (list.length ? `<div class="news">${list.map(n => {
    const tagName = safeUrl(n.link) ? 'a' : 'div';
    return `<${tagName} class="n"${tagName === 'a' ? ` href="${safeUrl(n.link)}" target="_blank" rel="noopener noreferrer"` : ''}>${safeUrl(n.image) ? `<img src="${safeUrl(n.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    <div class="nb"><h3>${esc(n.title)}</h3>${n.summary ? `<p>${esc(n.summary)}</p>` : ''}<div class="src"><span>${esc(n.source)}</span><span>${n.date ? esc(ago(n.date)) : ''}</span></div></div></${tagName}>`;
  }).join('')}</div>` : `<div class="empty">${esc(T('no_news'))}</div>`);
}
const errBlock = e => `<div class="empty"><p>${esc(e && e.code === 'rate' ? T('e_rate') : T('err_net'))}</p><button class="btn pri" type="button" data-retry>${esc(T('retry'))}</button></div>`;

/* ---------- match details ---------- */
const STATS_T = () => (I[S.lang] && I[S.lang]._stats) || {};
const PER = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5', quarter_1: 'Q1', quarter_2: 'Q2', quarter_3: 'Q3', quarter_4: 'Q4', over_time: 'OT', overtime: 'OT', penalties: 'SO' };
function demoDetail(m) {
  const ev = [];
  if (m.state !== 'pre') {
    for (let i = 0; i < (m.hs || 0) && i < 6; i++) ev.push({ min: 10 + i * 17, side: 'h', type: 'Goal', detail: 'Normal Goal', player: 'Player ' + (7 + i), assist: '' });
    for (let i = 0; i < (m.as || 0) && i < 6; i++) ev.push({ min: 14 + i * 19, side: 'a', type: 'Goal', detail: 'Normal Goal', player: 'Player ' + (9 + i), assist: '' });
    ev.push({ min: 33, side: 'a', type: 'Card', detail: 'Yellow Card', player: 'Player 4', assist: '' });
    ev.push({ min: 61, side: 'h', type: 'subst', detail: 'Substitution 1', player: 'Player 11', assist: 'Player 19' });
    ev.sort((x, y) => x.min - y.min);
  }
  const xi = s => Array.from({ length: 11 }, (_, i) => ({ n: i + 1, name: `${s} ${i + 1}`, pos: i ? (i < 5 ? 'D' : i < 9 ? 'M' : 'F') : 'G' }));
  return { ...m, venue: 'Demo Arena', referee: '', ht: null, periods: [], events: m.sport === 'football' ? ev : [],
    stats: m.state === 'pre' || m.sport !== 'football' ? [] : [['Ball Possession', '54%', '46%'], ['Total Shots', 12, 9], ['Shots on Goal', 5, 3], ['Corner Kicks', 6, 4], ['Fouls', 11, 13], ['Yellow Cards', 1, 2]].map(([type, h, a]) => ({ type, h, a })),
    lineups: m.sport === 'football' ? [{ side: 'h', formation: '4-3-3', coach: 'Coach A', xi: xi('Player'), subs: [] }, { side: 'a', formation: '4-4-2', coach: 'Coach B', xi: xi('Player'), subs: [] }] : [] };
}
function evIcon(e) {
  const t = e.type.toLowerCase(), d = e.detail.toLowerCase();
  if (t === 'goal') return d.includes('missed') ? ['<i class="ei miss"></i>', T('missed_pen')] : ['<i class="ei goal"></i>', d.includes('own') ? T('own_goal') : d.includes('penalty') ? T('penalty') : T('goal')];
  if (t === 'card') return d.includes('red') || d.includes('second') ? ['<i class="ei red"></i>', T('red')] : ['<i class="ei yel"></i>', T('yellow')];
  if (t === 'subst') return ['<i class="ei sub">⇅</i>', T('sub_on')];
  if (t === 'var') return ['<i class="ei var">VAR</i>', 'VAR'];
  return ['<i class="ei"></i>', e.detail];
}
const numOf = v => { const n = parseFloat(String(v ?? '').replace('%', '')); return isNaN(n) ? 0 : n; };
function matchHtml(m, demo, updated) {
  const big = u => safeUrl(u) ? `<img src="${safeUrl(u)}" alt="" referrerpolicy="no-referrer" width="48" height="48">` : '<i></i>';
  const st = m.state === 'live' ? `<span class="mlive">${esc(m.elapsed != null ? m.elapsed + "'" : (m.short || T('live')))}</span>`
    : m.state === 'post' ? `<span>${esc(m.short === 'FT' ? T('ended') : m.short)}</span>` : `<span>${esc(isNaN(new Date(m.start)) ? '' : new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: !S.h24 }).format(new Date(m.start)))}</span>`;
  let h = (demo ? demoNote() : '') + `<button class="btn back" type="button" id="backBtn">← ${esc(T('back'))}</button>
  <section class="card mh"><div class="ml">${esc(m.league)}${m.country ? ' · ' + esc(m.country) : ''}</div>
    <div class="mrow"><div class="mt">${big(m.homeLogo)}<b>${esc(m.home)}</b></div>
    <div class="msc"><strong>${m.hs ?? '–'} : ${m.as ?? '–'}</strong>${st}${m.ht && m.ht.home != null ? `<small>${esc(T('half_time'))} ${m.ht.home}:${m.ht.away}</small>` : ''}</div>
    <div class="mt">${big(m.awayLogo)}<b>${esc(m.away)}</b></div></div>
    ${m.venue || m.referee ? `<div class="mv">${m.venue ? esc(T('venue')) + ': ' + esc(m.venue) : ''}${m.referee ? ' · ' + esc(T('referee')) + ': ' + esc(m.referee) : ''}</div>` : ''}</section>`;
  if (m.periods && m.periods.length) h += `<section class="card"><h2 class="h18">${esc(T('periods'))}</h2><div class="per" data-cols="${m.periods.length}"><span></span>${m.periods.map(p => `<b>${esc(PER[p.name] || p.name)}</b>`).join('')}
    <span>${esc(m.home)}</span>${m.periods.map(p => `<span>${p.h ?? '–'}</span>`).join('')}<span>${esc(m.away)}</span>${m.periods.map(p => `<span>${p.a ?? '–'}</span>`).join('')}</div></section>`;
  if (m.events && m.events.length) h += `<section class="card"><h2 class="h18">${esc(T('events'))}</h2><ol class="evs">${m.events.map(e => {
      const [ic, lbl] = evIcon(e);
      return `<li class="${e.side === 'a' ? 'ea' : 'eh'}"><span class="emin">${e.min != null ? esc(e.min + (e.extra ? '+' + e.extra : '') + "'") : ''}</span>${ic}<span class="etx"><b>${esc(e.player)}</b>${e.assist ? `<small>${esc(e.type.toLowerCase() === 'subst' ? '⇄ ' : '')}${esc(e.assist)}</small>` : ''}<small class="muted">${esc(lbl)}</small></span></li>`;
    }).join('')}</ol></section>`;
  if (m.stats && m.stats.length) h += `<section class="card"><h2 class="h18">${esc(T('stats'))}</h2>${m.stats.map(s => {
      const a = numOf(s.h), b = numOf(s.a), tot = a + b || 1;
      return `<div class="stat"><div class="sl"><b>${esc(s.h ?? 0)}</b><span>${esc(STATS_T()[s.type] || s.type.replace(/_/g, ' '))}</span><b>${esc(s.a ?? 0)}</b></div>
        <div class="sb"><i data-w="${Math.round(a / tot * 100)}"></i><i data-w="${Math.round(b / tot * 100)}"></i></div></div>`;
    }).join('')}</section>`;
  if (m.lineups && m.lineups.length) h += `<section class="card"><h2 class="h18">${esc(T('lineups'))}</h2><div class="lus">${['h', 'a'].map(sd => {
      const l = m.lineups.find(x => x.side === sd); if (!l) return '<div></div>';
      return `<div><div class="luh"><b>${esc(sd === 'h' ? m.home : m.away)}</b><span>${esc(l.formation)}</span></div><ol>${l.xi.map(p => `<li><span>${esc(p.n)}</span>${esc(p.name)}</li>`).join('')}</ol>
        ${l.subs.length ? `<div class="lbl">${esc(T('subs'))}</div><ol class="subs">${l.subs.map(p => `<li><span>${esc(p.n)}</span>${esc(p.name)}</li>`).join('')}</ol>` : ''}
        ${l.coach ? `<div class="small muted">${esc(T('coach'))}: ${esc(l.coach)}</div>` : ''}</div>`;
    }).join('')}</div></section>`;
  if (!(m.events && m.events.length) && !(m.stats && m.stats.length) && !(m.lineups && m.lineups.length) && !(m.periods && m.periods.length)) h += `<div class="empty">${esc(T('no_details'))}</div>`;
  h += `<div class="meta"><span class="pulse">${esc(T('updated'))} ${esc(fmtTime(new Date(updated)))}</span><span>${esc(T('provider'))}: ${demo ? esc(T('demo')) : 'API-Sports'}</span></div>`;
  return h;
}
async function viewMatch(id, quiet) {
  const known = seen.get(id);
  if (!quiet) V.innerHTML = known ? `<div id="mv">${matchHtml({ ...known, events: [], stats: [], lineups: [], periods: [] }, false, Date.now()).replace(/<div class="empty">[^<]*<\/div>/, skel(3))}</div>` : `<div id="mv">${skel(4)}</div>`;
  try {
    let m, demo = false, updated = Date.now();
    if (id.startsWith('demo-') || !(st.server && st.cfg && st.cfg.scores)) {
      if (!known) throw Object.assign(new Error('nf'), { code: 'nf' });
      m = demoDetail(known); demo = true;
    } else {
      const j = await api('/api/match?id=' + encodeURIComponent(id)); m = j.item; updated = j.updated;
    }
    if (st.route !== 'match' || st.matchId !== id) return;
    $('#mv').innerHTML = matchHtml(m, demo, updated);
    document.querySelectorAll('#mv [data-w]').forEach(i => i.style.setProperty('--w', i.dataset.w + '%'));
    document.querySelectorAll('#mv [data-cols]').forEach(g => { g.style.gridTemplateColumns = `minmax(90px,1.6fr) repeat(${+g.dataset.cols}, minmax(30px,1fr))`; });
    clearInterval(st.timer);
    if (m.state === 'live') st.timer = setInterval(() => viewMatch(id, true), 60000);
  } catch (e) { if (st.route === 'match') $('#mv').innerHTML = `<button class="btn back" type="button" id="backBtn">← ${esc(T('back'))}</button>` + errBlock(e); }
}

/* ---------- auth & profile ---------- */
let authTab = 'login';
function viewProfile() {
  if (!st.server) { V.innerHTML = `<div class="card empty">${esc(T('e_server'))}</div>`; return; }
  if (!st.user) {
    V.innerHTML = `<div class="card narrow">
      <div class="seg mb16" role="tablist"><button type="button" role="tab" data-auth="login" aria-selected="${authTab === 'login'}">${esc(T('login'))}</button><button type="button" role="tab" data-auth="register" aria-selected="${authTab === 'register'}">${esc(T('register'))}</button></div>
      <form class="form" id="authForm" novalidate>
        ${authTab === 'register' ? `<div class="field"><label for="fName">${esc(T('name'))}</label><input id="fName" name="name" autocomplete="name" maxlength="60" required></div>` : ''}
        <div class="field"><label for="fEmail">${esc(T('email'))}</label><input id="fEmail" name="email" type="email" inputmode="email" autocomplete="email" maxlength="254" required></div>
        <div class="field"><label for="fPass">${esc(T('password'))}</label><input id="fPass" name="password" type="password" autocomplete="${authTab === 'register' ? 'new-password' : 'current-password'}" minlength="8" maxlength="200" required>${authTab === 'register' ? `<span class="hint">${esc(T('pass_hint'))}</span>` : ''}</div>
        <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
        <div id="humanBox"></div>
        <div class="err" id="authErr" role="alert"></div>
        <button class="btn pri wide" type="submit" id="authSubmit">${esc(T(authTab))}</button>
      </form></div>`;
    prepareHuman();
    return;
  }
  const u = st.user;
  V.innerHTML = `<div class="stack mid">
    <div class="card prof"><div class="big">${esc((u.name || '?').charAt(0).toUpperCase())}</div><div><h2>${esc(T('hello'))}, ${esc(u.name)}</h2><div class="muted small">${esc(u.email)}</div><div class="muted small">${esc(T('member_since'))}: ${esc(new Intl.DateTimeFormat(locale(), { day: '2-digit', month: '2-digit', year: 'numeric' }).format(u.created))}</div></div></div>
    <form class="card form" id="nameForm"><div class="field"><label for="pName">${esc(T('name'))}</label><input id="pName" value="${esc(u.name)}" maxlength="60" autocomplete="name"></div><button class="btn pri" type="submit">${esc(T('save'))}</button></form>
    ${settingsCard()}
    <details class="card"><summary>${esc(T('change_pass'))}</summary><form class="form" id="passForm">
      <div class="field"><label for="pCur">${esc(T('cur_pass'))}</label><input id="pCur" type="password" autocomplete="current-password" required></div>
      <div class="field"><label for="pNew">${esc(T('new_pass'))}</label><input id="pNew" type="password" autocomplete="new-password" minlength="8" required><span class="hint">${esc(T('pass_hint'))}</span></div>
      <div class="err" id="passErr" role="alert"></div><button class="btn pri" type="submit">${esc(T('save'))}</button></form></details>
    <div class="card stack"><button class="btn" type="button" id="logoutBtn">${esc(T('logout'))}</button><button class="btn" type="button" id="logoutAllBtn">${esc(T('logout_all'))}</button></div>
    <details class="card"><summary class="red">${esc(T('delete_acc'))}</summary><form class="form" id="delForm"><p class="small muted">${esc(T('delete_warn'))}</p>
      <div class="field"><label for="dPass">${esc(T('password'))}</label><input id="dPass" type="password" autocomplete="current-password" required></div>
      <div class="err" id="delErr" role="alert"></div><button class="btn danger" type="submit">${esc(T('delete_acc'))}</button></form></details></div>`;
}
function settingsCard() {
  return `<div class="card form" id="setCard"><h2 class="h18">${esc(T('nav_settings'))}</h2>
    <div class="field"><label for="sLang">${esc(T('language'))}</label><select id="sLang">${LANGS.map(k => `<option value="${k}"${k === S.lang ? ' selected' : ''}>${esc(I[k]._n)}</option>`).join('')}</select></div>
    <div class="field"><span class="lbl m0">${esc(T('theme'))}</span><div class="seg" role="radiogroup">${['auto', 'light', 'dark'].map(t => `<button type="button" role="radio" data-theme="${t}" aria-checked="${S.theme === t}">${esc(T('t_' + t))}</button>`).join('')}</div></div>
    <div class="field"><label for="sSport">${esc(T('default_sport'))}</label><select id="sSport">${SPORTS.map(s => `<option value="${s}"${s === S.sport ? ' selected' : ''}>${esc(T(s))}</option>`).join('')}</select></div>
    <label class="switch"><span>${esc(T('time24'))}</span><input type="checkbox" id="sH24"${S.h24 ? ' checked' : ''}></label>
    <p class="hint m0">${esc(T('settings_note'))}</p></div>`;
}
function viewSettings() { V.innerHTML = `<div class="mid">${settingsCard()}</div>`; }
function viewText(kind) {
  const body = kind === 'privacy' ? T('privacy_body') : T('about_p');
  V.innerHTML = `<article class="card prose wide720"><h1 class="h24">${esc(T(kind === 'privacy' ? 'nav_privacy' : 'about_t'))}</h1>${body.split('\n\n').map(p => `<p>${esc(p)}</p>`).join('')}<p class="muted small">${esc(T('footer'))}</p></article>`;
}

/* human verification: Cloudflare Turnstile when configured, otherwise proof-of-work */
let humanPromise = null;
function prepareHuman() {
  const box = $('#humanBox'); if (!box) return;
  box.innerHTML = `<div class="human" id="humanSt"><i></i><span>${esc(T('human'))}</span></div><div id="tsBox"></div>`;
  humanPromise = getHuman().then(h => { const s = $('#humanSt'); if (s) { s.classList.add('ok'); s.lastElementChild.textContent = T('human_ok'); } return h; });
  humanPromise.catch(() => { const s = $('#humanSt'); if (s) s.lastElementChild.textContent = T('e_human'); });
}
async function getHuman() {
  const ch = await api('/api/human');
  if (ch.type === 'turnstile') {
    await new Promise((res, rej) => { if (window.turnstile) return res(); const s = document.createElement('script'); s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    return new Promise((res, rej) => window.turnstile.render('#tsBox', { sitekey: ch.siteKey, callback: token => res({ token }), 'error-callback': rej, language: S.lang }));
  }
  const enc = new TextEncoder();
  for (let n = 0; n < 5e7; n++) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(ch.challenge + n)));
    let z = 0; for (const b of h) { if (b === 0) { z += 8; continue; } z += Math.clz32(b) - 24; break; }
    if (z >= ch.bits) return { ...ch, nonce: String(n) };
    if (n % 3000 === 0) await new Promise(r => setTimeout(r));
  }
  throw new Error('pow');
}
async function submitAuth(form) {
  const err = $('#authErr'), btn = $('#authSubmit'), fd = new FormData(form);
  const email = String(fd.get('email') || '').trim(), password = String(fd.get('password') || ''), name = String(fd.get('name') || '').trim();
  err.textContent = '';
  if (!/^\S+@\S+\.\S+$/.test(email)) return (err.textContent = T('e_email'));
  if (authTab === 'register') {
    if (!name) return (err.textContent = T('e_name'));
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return (err.textContent = T('e_password'));
  }
  btn.disabled = true; btn.textContent = T('human_wait');
  try {
    const human = await humanPromise;
    const body = { email, password, human, website: String(fd.get('website') || '') };
    if (authTab === 'register') Object.assign(body, { name, settings: { lang: S.lang, theme: S.theme, sport: S.sport, h24: S.h24, favLeagues: S.favLeagues } });
    const j = await api('/api/' + authTab, body);
    setUser(j.user); toast(T('saved')); go('profile');
  } catch (e) {
    err.textContent = errText(e); btn.disabled = false; btn.textContent = T(authTab); prepareHuman();
  }
}
function setUser(u) {
  st.user = u;
  if (u && u.settings) { Object.assign(S, u.settings); store.set('settings', S); st.sport = S.sport; applyTheme(); }
  renderShell();
}

/* ---------- router ---------- */
function go(r) { if (location.hash !== '#' + r) location.hash = r; else route(); }
function route() {
  const r = location.hash.slice(1);
  clearInterval(st.timer);
  if (/^m-[a-z]{2,4}-[\w-]{1,40}$/.test(r)) {
    st.route = 'match'; st.matchId = r.slice(2);
    setDrawer(false); renderShell(); viewMatch(st.matchId); window.scrollTo(0, 0); return;
  }
  st.route = ALL.includes(r) ? r : 'live';
  setDrawer(false); renderShell();
  ({ live: viewLive, scores: viewScores, leagues: viewLeagues, news: viewNews, profile: viewProfile, settings: viewSettings, privacy: () => viewText('privacy'), about: () => viewText('about') })[st.route]();
  if (st.route === 'live' || st.route === 'scores') st.timer = setInterval(() => (st.route === 'live' ? viewLive(true) : st.dayOff === 0 && viewScores(true)), 30000);
  if (st.route === 'news') st.timer = setInterval(() => document.visibilityState === 'visible' && viewNews(), 300000);
  window.scrollTo(0, 0);
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,a'); if (!t) return;
  if (t.id === 'menuBtn') return setDrawer(true);
  if (t.id === 'closeBtn') return setDrawer(false);
  if (t.id === 'backBtn') { if (history.length > 1) history.back(); else go('scores'); return; }
  if (t.dataset.sport) { st.sport = t.dataset.sport; st.leagueFilter = ''; return st.route === 'live' ? viewLive() : viewScores(); }
  if (t.dataset.day !== undefined) { st.dayOff = +t.dataset.day; return viewScores(); }
  if (t.id === 'clearLf') { st.leagueFilter = ''; return viewScores(); }
  if (t.dataset.fav) {
    const l = t.dataset.fav, i = S.favLeagues.indexOf(l);
    i >= 0 ? S.favLeagues.splice(i, 1) : S.favLeagues.push(l); saveSettings();
    return t.setAttribute('aria-pressed', String(i < 0));
  }
  if (t.dataset.lsport) { st.leaguesSport = t.dataset.lsport; document.querySelectorAll('[data-lsport]').forEach(b => b.setAttribute('aria-pressed', String(b === t))); return drawLeagues(); }
  if (t.dataset.open) { st.leagueFilter = t.dataset.open; st.sport = t.dataset.osport; st.dayOff = 0; return go('scores'); }
  if (t.dataset.src) { st.newsSrc = t.dataset.src; return viewNews(); }
  if (t.dataset.retry !== undefined) return route();
  if (t.dataset.auth) { authTab = t.dataset.auth; return viewProfile(); }
  if (t.dataset.theme) { S.theme = t.dataset.theme; saveSettings(); applyTheme(); document.querySelectorAll('button[data-theme]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.theme === S.theme))); return; }
  if (t.id === 'logoutBtn' || t.id === 'logoutAllBtn') {
    return api(t.id === 'logoutBtn' ? '/api/logout' : '/api/me/logout-all', {}).then(() => { setUser(null); viewProfile(); }).catch(err => toast(errText(err)));
  }
  if (t.id === 'installBtn' && st.deferredInstall) { st.deferredInstall.prompt(); st.deferredInstall = null; t.hidden = true; }
});
$('#scrim').addEventListener('click', () => setDrawer(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape') setDrawer(false); });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'langSel' || t.id === 'sLang') { S.lang = t.value; saveSettings(); return route(); }
  if (t.id === 'sSport') { S.sport = st.sport = t.value; saveSettings(); return toast(T('saved')); }
  if (t.id === 'sH24') { S.h24 = t.checked; saveSettings(); return toast(T('saved')); }
});
document.addEventListener('input', e => { if (e.target.id === 'lq') { st.leaguesQ = e.target.value; drawLeagues(); } });
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'authForm') return submitAuth(f);
  if (f.id === 'nameForm') { try { setUser((await api('/api/me', { name: $('#pName').value })).user); toast(T('saved')); viewProfile(); } catch (er) { toast(errText(er)); } return; }
  if (f.id === 'passForm') {
    const nv = $('#pNew').value;
    if (nv.length < 8 || !/[A-Za-z]/.test(nv) || !/\d/.test(nv)) return ($('#passErr').textContent = T('e_password'));
    try { await api('/api/me/password', { current: $('#pCur').value, next: nv }); toast(T('saved')); viewProfile(); } catch (er) { $('#passErr').textContent = errText(er); }
    return;
  }
  if (f.id === 'delForm') { try { await api('/api/me/delete', { password: $('#dPass').value }); setUser(null); go('live'); } catch (er) { $('#delErr').textContent = errText(er); } }
});
window.addEventListener('hashchange', route);
window.addEventListener('online', () => ($('#offlineBanner').hidden = true));
window.addEventListener('offline', () => ($('#offlineBanner').hidden = false));
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); st.deferredInstall = e; $('#installBtn').hidden = false; });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

/* real-time push from the server */
function connectStream() {
  if (!window.EventSource || !st.cfg || !st.cfg.scores) return;
  try {
    st.es = new EventSource('/api/stream');
    st.es.addEventListener('live', () => { if (st.route === 'live' && st.sport === 'football') viewLive(true); });
  } catch {}
}

/* ---------- boot ---------- */
(async function boot() {
  applyTheme();
  $('#offlineBanner').hidden = navigator.onLine !== false;
  try { st.cfg = await api('/api/config'); st.server = true; st.csrf = st.cfg.csrf; if (st.cfg.user) setUser(st.cfg.user); } catch { st.server = false; }
  route();
  connectStream();
  if ('serviceWorker' in navigator && st.server && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
