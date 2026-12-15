// Rink & Pitch Lab data builder
// Hakee syvädatan (Understat + Fantasy Premier League) ja laskee taktiset sormenjäljet,
// prosenttipisteet, pelityylit, pelaajaprofiilit ja Unitedin erikoissisällön.
// Ajetaan GitHub Actionsissa. Uusi haku tehdään vain, jos edellinen on yli REFRESH_HOURS vanha.
//
// Käyttö: node scripts/build-lab.mjs --out _site/lab/data.json [--prev prev.json] [--force]
// Ei riippuvuuksia: vaatii vain Node 20+.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { LAB_LEAGUES, FOCUS, MANAGERS, ERA_FIRST_SEASON, REFRESH_HOURS, FPL_TEAM_ALIASES } from './lab-config.mjs';
import { buildOpen } from './lab-open.mjs';
import { buildHockey } from './lab-hockey.mjs';

const args = process.argv.slice(2);
const arg = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const OUT = arg('--out', 'lab-data.json');
const PREV = arg('--prev');
const CACHE_IN = arg('--cache-in');
const HOCKEY_IN = arg('--hockey-prev');
const HOCKEY_CACHE_IN = arg('--hockey-cache-in');
const SKIP_HOCKEY = args.includes('--no-hockey');
const SKIP_FOOTBALL = args.includes('--no-football');
const FORCE = args.includes('--force') || process.env.FORCE_LAB === 'true';
const NOW = new Date();
const SEASON = NOW.getUTCMonth() + 1 >= 7 ? NOW.getUTCFullYear() : NOW.getUTCFullYear() - 1;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const status = [];

// ---------- helpers ----------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const num = (v) => { if (v == null || v === '') return 0; const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const slug = (t) => String(t).replace(/ /g, '_');
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

async function fetchRaw(url, headers = {}, timeout = 20000) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, 'Accept-Language': 'en', ...headers } });
      clearTimeout(timer);
      if (res.status === 429) { await sleep(4000 * (attempt + 1)); throw new Error('HTTP 429'); }
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 140);
        const err = new Error(`HTTP ${res.status}${body ? ` ${body}` : ''}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 408) err.final = true;
        throw err;
      }
      return await res.text();
    } catch (e) { clearTimeout(timer); last = e; if (e.final) break; await sleep(700 * (attempt + 1)); }
  }
  throw last;
}

async function track(name, fn) {
  const t0 = Date.now();
  try {
    const out = await fn();
    status.push({ name, ok: true, ms: Date.now() - t0 });
    return out;
  } catch (e) {
    status.push({ name, ok: false, error: String(e.message || e).slice(0, 160), ms: Date.now() - t0 });
    console.warn(`! ${name}: ${e.message || e}`);
    return null;
  }
}

async function pool(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---------- Understat ----------
// Understat lataa datansa sisäisestä rajapinnasta (getLeagueData jne.). Jos se ei vastaa,
// luetaan sama data sivun HTML:stä, johon se on upotettu JSON.parse('...')-muodossa.
const US = 'https://understat.com';
let usDelay = Promise.resolve();
async function usThrottle() { const p = usDelay; let release; usDelay = new Promise(r => (release = r)); await p; setTimeout(release, 350); }

function decodeEmbedded(s) {
  return s.replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\'/g, "'").replace(/\\\\/g, '\\');
}
export function parseUnderstatHtml(html) {
  const out = {};
  const re = /var\s+(\w+)\s*=\s*JSON\.parse\(\s*'((?:\\'|[^'])*)'\s*\)/g;
  let m;
  while ((m = re.exec(html))) { try { out[m[1]] = JSON.parse(decodeEmbedded(m[2])); } catch { /* skip */ } }
  return out;
}

// Understat vaatii nykyään istuntoevästeen: ensin haetaan etusivu, sen evästeet
// lähetetään mukana rajapintakutsuissa (sama tapa kuin soccerdata-kirjastossa).
const usJar = new Map();
let usReady = null;
function usStoreCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) { const kv = c.split(';')[0]; const i = kv.indexOf('='); if (i > 0) usJar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
}
const usCookieHeader = () => [...usJar].map(([k, v]) => `${k}=${v}`).join('; ');
const pageTitle = (html) => ((html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim().slice(0, 60);

async function usGet(path, headers) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const h = { 'User-Agent': UA, 'Accept-Language': 'en-GB,en;q=0.9', ...headers };
      if (usJar.size) h.Cookie = usCookieHeader();
      const res = await fetch(`${US}/${path}`, { signal: ctrl.signal, headers: h });
      clearTimeout(timer);
      usStoreCookies(res);
      const text = await res.text();
      if (res.status === 429) { await sleep(4000 * (attempt + 1)); throw new Error('HTTP 429'); }
      return { status: res.status, text };
    } catch (e) { clearTimeout(timer); last = e; await sleep(700 * (attempt + 1)); }
  }
  throw last;
}
function usSession() {
  if (!usReady) usReady = usGet('', { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' })
    .then(r => console.log(`Understat session: HTTP ${r.status}, ${usJar.size} cookies${r.status !== 200 ? `, page "${pageTitle(r.text)}"` : ''}`))
    .catch(e => console.warn(`! Understat homepage: ${e.message}`));
  return usReady;
}

async function understat(kind, pagePath, apiPath) {
  await usSession();
  await usThrottle();
  let why;
  try {
    const r = await usGet(apiPath, { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/javascript, */*; q=0.01', Referer: `${US}/${pagePath}` });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}${pageTitle(r.text) ? ` "${pageTitle(r.text)}"` : ''}`);
    if (/^\s*</.test(r.text)) throw new Error(`HTML instead of JSON${pageTitle(r.text) ? ` "${pageTitle(r.text)}"` : ''}`);
    const j = JSON.parse(r.text);
    if (j && typeof j === 'object' && Object.keys(j).length) return j;
    throw new Error('empty');
  } catch (e) { why = e.message; }
  await usThrottle();
  const r = await usGet(pagePath, { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' });
  const v = parseUnderstatHtml(r.text);
  if (!Object.keys(v).length) throw new Error(`no data on ${pagePath} (api: ${why}; page: HTTP ${r.status} "${pageTitle(r.text)}")`);
  return v;
}

const usLeague = async (key, season) => {
  const j = await understat('league', `league/${key}/${season}`, `getLeagueData/${key}/${season}`);
  return { teams: j.teams || j.teamsData || {}, players: j.players || j.playersData || [], dates: j.dates || j.datesData || [] };
};
const usTeam = async (title, season) => {
  const j = await understat('team', `team/${slug(title)}/${season}`, `getTeamData/${slug(title)}/${season}`);
  return { dates: j.dates || j.datesData || [], statistics: j.statistics || j.statisticsData || {}, players: j.players || j.playersData || [] };
};
const usMatch = async (id) => {
  const j = await understat('match', `match/${id}`, `getMatchData/${id}`);
  const shots = j.shots || j.shotsData || {};
  return { h: shots.h || [], a: shots.a || [] };
};

// ---------- metrics ----------
const PCT_AXES = [
  // key, higher is better for the percentile, label
  ['press', false], ['territory', true], ['attack', true], ['quality', true], ['defence', false], ['box', true], ['setpieces', true], ['counters', true],
];

function teamMetrics(t, stats) {
  const h = t.history || [];
  const gp = h.length;
  const S = (f) => sum(h, f);
  const ppdaAtt = S(x => num(x.ppda?.att)), ppdaDef = S(x => num(x.ppda?.def));
  const deep = S(x => num(x.deep)), deepA = S(x => num(x.deep_allowed));
  const m = {
    gp, w: S(x => num(x.wins)), d: S(x => num(x.draws)), l: S(x => num(x.loses)),
    gf: S(x => num(x.scored)), ga: S(x => num(x.missed)), pts: S(x => num(x.pts)), xpts: S(x => num(x.xpts)),
    xg: S(x => num(x.xG)), xga: S(x => num(x.xGA)), npxg: S(x => num(x.npxG)), npxga: S(x => num(x.npxGA)),
    deep, deepA,
    press: ppdaDef ? ppdaAtt / ppdaDef : null,
    territory: deep + deepA ? deep / (deep + deepA) : null,
  };
  m.attack = gp ? m.npxg / gp : null;
  m.defence = gp ? m.npxga / gp : null;
  m.quality = m.box = m.setpieces = m.counters = null;
  if (stats && Object.keys(stats).length) {
    const sit = stats.situation || {};
    const v = (o, k) => num(o?.[k]);
    const np = ['OpenPlay', 'FromCorner', 'SetPiece', 'DirectFreekick'];
    const npShots = sum(np, k => v(sit[k], 'shots')), npXg = sum(np, k => v(sit[k], 'xG'));
    const spXg = sum(['FromCorner', 'SetPiece', 'DirectFreekick'], k => v(sit[k], 'xG'));
    const spXgA = sum(['FromCorner', 'SetPiece', 'DirectFreekick'], k => v(sit[k]?.against, 'xG'));
    if (npShots) m.quality = npXg / npShots;
    if (npXg) m.setpieces = spXg / npXg;
    m.spXgAgainstPerGame = gp ? spXgA / gp : null;
    const z = stats.shotZone || {};
    const zs = ['shotSixYardBox', 'shotPenaltyArea', 'shotOboxTotal'].map(k => v(z[k], 'shots'));
    if (zs[0] + zs[1] + zs[2]) m.box = (zs[0] + zs[1]) / (zs[0] + zs[1] + zs[2]);
    const sp = stats.attackSpeed || {};
    const spd = ['Normal', 'Slow', 'Fast'];
    const tot = sum(spd, k => v(sp[k], 'xG'));
    if (tot) m.counters = v(sp.Fast, 'xG') / tot;
    const totA = sum(spd, k => v(sp[k]?.against, 'xG'));
    m.fastXgAgainstShare = totA ? v(sp.Fast?.against, 'xG') / totA : null;
  }
  return m;
}

function percentile(value, values, higherBetter) {
  const vals = values.filter(v => v != null && Number.isFinite(v));
  if (value == null || vals.length < 3) return null;
  let below = 0, equal = 0;
  for (const v of vals) { if (higherBetter ? v < value : v > value) below++; else if (v === value) equal++; }
  return Math.round(((below + (equal - 1) / 2) / (vals.length - 1)) * 100);
}

function archetype(p) {
  const pr = p.press, te = p.territory;
  if (pr == null || te == null) return 'Balanced';
  if (pr >= 60 && te >= 60) return 'Dominate and press';
  if (pr < 45 && te >= 60) return 'Control the ball';
  if (pr >= 60 && te < 45) return 'Press and break';
  if (pr < 40 && te < 40) return 'Sit deep';
  return 'Balanced';
}

const STRONG = {
  press: (p) => `press harder than ${p}% of the league`,
  territory: () => 'spend long spells in the opponent’s half',
  attack: () => 'create more than most',
  quality: () => 'work for high-quality chances',
  defence: () => 'give opponents very little',
  box: () => 'take their shots from inside the box',
  setpieces: () => 'lean on set pieces',
  counters: () => 'are dangerous on the break',
};
const WEAK = {
  press: 'they rarely press high',
  territory: 'they spend a lot of time defending deep',
  attack: 'chance creation is a problem',
  quality: 'many of their shots are low quality',
  defence: 'they concede plenty of good chances',
  box: 'they shoot from distance a lot',
  setpieces: 'set pieces are not a weapon',
  counters: 'they rarely threaten on the break',
};
const joinAnd = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
function readStyle(name, p) {
  const axes = Object.entries(p).filter(([, v]) => v != null);
  const strong = axes.filter(([, v]) => v >= 65).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const weak = axes.filter(([, v]) => v <= 35).sort((a, b) => a[1] - b[1]).slice(0, 2);
  let s = strong.length ? `${name} ${joinAnd(strong.map(([k, v]) => STRONG[k](v)))}.` : `${name} sit close to the league average on most measures.`;
  if (weak.length) s += ` On the other hand, ${joinAnd(weak.map(([k]) => WEAK[k]))}.`;
  return s;
}

// ---------- league ----------
async function buildLeague(L, wantStats) {
  const lg = await track(`Understat league ${L.short}`, () => usLeague(L.key, SEASON));
  if (!lg || !Object.keys(lg.teams).length) return null;
  const teams = Object.values(lg.teams);
  const stats = {};
  if (wantStats) {
    await pool(teams, 3, async (t) => {
      const td = await track(`Understat team ${t.title}`, () => usTeam(t.title, SEASON));
      if (td) stats[t.title] = td;
    });
  }
  const rows = teams.map(t => ({ id: String(t.id), title: t.title, m: teamMetrics(t, stats[t.title]?.statistics), raw: t, td: stats[t.title] }));
  for (const [k, hb] of PCT_AXES) {
    const vals = rows.map(r => r.m[k]);
    for (const r of rows) { r.p = r.p || {}; r.p[k] = percentile(r.m[k], vals, hb); }
  }
  for (const r of rows) {
    r.style = archetype(r.p);
    r.read = readStyle(r.title, r.p);
  }
  rows.sort((a, b) => b.m.pts - a.m.pts || (b.m.gf - b.m.ga) - (a.m.gf - a.m.ga) || b.m.gf - a.m.gf);
  rows.forEach((r, i) => { r.rank = i + 1; });
  return { L, rows, dates: lg.dates, players: lg.players };
}

// ---------- players ----------
const GROUP = (pos) => { const f = String(pos || '').trim().split(/\s+/)[0]; return f === 'GK' ? 'GK' : f === 'D' ? 'DF' : f === 'M' ? 'MF' : f === 'F' ? 'FW' : 'MF'; };

function buildPlayers(leagues, fpl) {
  const all = [];
  for (const lg of leagues) {
    if (!lg) continue;
    for (const p of lg.players || []) {
      const mins = num(p.time);
      if (mins < 270) continue;
      const per = (v) => (num(v) * 90) / mins;
      const shots = num(p.shots);
      all.push({
        id: String(p.id), name: p.player_name, team: String(p.team_title || '').split(',').pop().trim(), lg: lg.L.key, g: GROUP(p.position), pos: p.position,
        gp: num(p.games), min: mins, goals: num(p.goals), npg: num(p.npg), ast: num(p.assists),
        xg: r2(num(p.xG)), npxg: r2(num(p.npxG)), xa: r2(num(p.xA)), shots, kp: num(p.key_passes),
        m: { npxg90: per(p.npxG), xa90: per(p.xA), shots90: per(shots), kp90: per(p.key_passes), chain90: per(p.xGChain), build90: per(p.xGBuildup), qual: shots ? num(p.npxG) / shots : null },
      });
    }
  }
  // FPL (Valioliiga): puolustustilastot ja Optan xG
  if (fpl) {
    const teamName = new Map(fpl.teams.map(t => [t.id, FPL_TEAM_ALIASES[t.name] || t.name]));
    const epl = all.filter(p => p.lg === 'EPL');
    let matched = 0;
    for (const e of fpl.elements) {
      const tn = norm(teamName.get(e.team));
      const cands = epl.filter(p => { const pt = norm(p.team); return pt === tn || pt.startsWith(tn) || tn.startsWith(pt); });
      if (!cands.length) continue;
      const full = norm(`${e.first_name} ${e.second_name}`), last = norm(e.second_name).split(' ').pop(), web = norm(e.web_name), fi = norm(e.first_name)[0];
      const hit = cands.find(p => norm(p.name) === full)
        || cands.find(p => { const n = norm(p.name); return n.split(' ').includes(last) && n[0] === fi; })
        || cands.find(p => norm(p.name) === web)
        || cands.find(p => norm(p.name).split(' ').pop() === web);
      if (!hit || hit.fpl) continue;
      const mins = num(e.minutes);
      hit.fpl = { min: mins, xg: r2(num(e.expected_goals)), xa: r2(num(e.expected_assists)), dc: num(e.defensive_contribution), tk: num(e.tackles), rec: num(e.recoveries), cbi: num(e.clearances_blocks_interceptions) };
      if (mins >= 90) hit.m.dc90 = (num(e.defensive_contribution) * 90) / mins;
      matched++;
    }
    status.push({ name: `FPL players matched to Understat: ${matched}`, ok: matched > 100 });
  }
  // prosenttipisteet saman pelipaikkaryhmän pelaajista (vähintään 450 min, kaikki 5 sarjaa)
  const keys = [['npxg90', true], ['xa90', true], ['shots90', true], ['kp90', true], ['chain90', true], ['build90', true], ['qual', true], ['dc90', true]];
  for (const grp of ['GK', 'DF', 'MF', 'FW']) {
    const pool_ = all.filter(p => p.g === grp && p.min >= 450);
    for (const [k, hb] of keys) {
      const vals = pool_.map(p => p.m[k]);
      for (const p of all.filter(x => x.g === grp)) { p.p = p.p || {}; p.p[k] = percentile(p.m[k], vals, hb); }
    }
  }
  for (const p of all) {
    p.tags = playerTags(p);
    for (const k of Object.keys(p.m)) p.m[k] = r2(p.m[k], k === 'qual' ? 3 : 2);
  }
  return all;
}

// Pelaajat pakataan sarakemuotoon, jotta tiedosto pysyy kevyenä puhelimessa.
const P_COLS = ['id', 'name', 'team', 'lg', 'g', 'gp', 'min', 'goals', 'npg', 'ast', 'xg', 'npxg', 'xa', 'shots', 'kp'];
const P_KEYS = ['npxg90', 'xa90', 'shots90', 'kp90', 'chain90', 'build90', 'qual', 'dc90'];
const TAGS = ['Gets on the end of chances', 'Shoots from great positions', 'Shoots from distance', 'Creates for others', 'Involved in build-up', 'Always part of attacks', 'Wins the ball back', 'Finishing above expectation', 'Finishing below expectation'];
function packPlayers(list) {
  return {
    cols: P_COLS, keys: P_KEYS, tags: TAGS,
    rows: list.map(p => [
      ...P_COLS.map(c => p[c]),
      P_KEYS.map(k => p.m[k] ?? null),
      P_KEYS.map(k => p.p?.[k] ?? null),
      p.tags.map(t => TAGS.indexOf(t)),
      p.fpl ? [p.fpl.xg, p.fpl.xa, p.fpl.dc, p.fpl.min] : null,
    ]),
  };
}

function playerTags(p) {
  const t = [], P = p.p || {};
  const diff = p.npg - num(p.npxg);
  if (P.npxg90 >= 80) t.push('Gets on the end of chances');
  if (P.qual >= 80 && p.shots >= 10) t.push('Shoots from great positions');
  if (P.qual != null && P.qual <= 20 && P.shots90 >= 60) t.push('Shoots from distance');
  if (P.xa90 >= 80 || P.kp90 >= 85) t.push('Creates for others');
  if (P.build90 >= 80) t.push('Involved in build-up');
  if (P.chain90 >= 85) t.push('Always part of attacks');
  if (P.dc90 >= 80) t.push('Wins the ball back');
  if (diff >= 3) t.push('Finishing above expectation');
  if (diff <= -3) t.push('Finishing below expectation');
  return t.slice(0, 4);
}

// ---------- United ----------
const short = (r) => ({ Goal: 'G', OwnGoal: 'OG', SavedShot: 'S', MissedShots: 'M', BlockedShot: 'B', ShotOnPost: 'P' }[r] || 'M');
const sit = (s) => ({ OpenPlay: 'open', FromCorner: 'corner', SetPiece: 'setpiece', DirectFreekick: 'freekick', Penalty: 'penalty' }[s] || 'open');

async function buildFocus(eplLeague, prev) {
  const row = eplLeague.rows.find(r => r.title === FOCUS.team);
  if (!row) { status.push({ name: `Focus team ${FOCUS.team} not found`, ok: false }); return null; }
  const h = (row.raw.history || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const roll = (k) => h.map((_, i) => { const s = h.slice(Math.max(0, i - 4), i + 1); return r2(sum(s, x => num(x[k])) / s.length); });
  const trend = { xg: roll('xG'), xga: roll('xGA'), dates: h.map(x => String(x.date).slice(0, 10)) };

  // ottelut + laukaukset (välimuisti edellisestä ajosta)
  const prevMatches = new Map((prev?.focus?.matches || []).map(m => [m.id, m]));
  const played = (eplLeague.dates || []).filter(d => (d.isResult === true || d.isResult === 'true') && (d.h?.title === FOCUS.team || d.a?.title === FOCUS.team))
    .sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)));
  const matches = [];
  for (const d of played) {
    const id = String(d.id);
    const home = d.h.title === FOCUS.team;
    const opp = home ? d.a.title : d.h.title;
    const date = String(d.datetime).slice(0, 10);
    const hist = h.find(x => String(x.date).slice(0, 10) === date) || {};
    let shots = prevMatches.get(id)?.shots || null;
    if (!shots) {
      const sd = await track(`Understat match ${id}`, () => usMatch(id));
      if (sd) {
        const slim = (s) => [num(s.minute), r2(num(s.xG), 3), r2(num(s.X), 3), r2(num(s.Y), 3), short(s.result), sit(s.situation), s.player, s.lastAction || ''];
        const mine = home ? sd.h : sd.a, theirs = home ? sd.a : sd.h;
        shots = { us: mine.map(slim), them: theirs.map(slim) };
      }
    }
    matches.push({
      id, date, home, opp,
      gf: num(home ? d.goals?.h : d.goals?.a), ga: num(home ? d.goals?.a : d.goals?.h),
      xg: r2(num(home ? d.xG?.h : d.xG?.a)), xga: r2(num(home ? d.xG?.a : d.xG?.h)),
      ppda: hist.ppda ? r2(num(hist.ppda.att) / Math.max(num(hist.ppda.def), 1), 1) : null,
      ppdaOpp: hist.ppda_allowed ? r2(num(hist.ppda_allowed.att) / Math.max(num(hist.ppda_allowed.def), 1), 1) : null,
      deep: hist.deep != null ? num(hist.deep) : null, deepOpp: hist.deep_allowed != null ? num(hist.deep_allowed) : null,
      shots,
    });
  }

  // muodostelmat ja pelitilanteet
  const st = row.td?.statistics || {};
  const per90 = (o) => { const t = num(o?.time); return t ? { min: t, xg: r2((num(o.xG) * 90) / t), xga: r2((num(o.against?.xG) * 90) / t), goals: num(o.goals), against: num(o.against?.goals) } : null; };
  const formations = Object.entries(st.formation || {}).map(([k, o]) => ({ shape: k, ...per90(o) })).filter(x => x.min).sort((a, b) => b.min - a.min);
  const gs = st.gameState || {};
  const pick = (keys) => { const os = keys.map(k => gs[k]).filter(Boolean); if (!os.length) return null; const t = sum(os, o => num(o.time)); return t ? { min: t, xg: r2(sum(os, o => num(o.xG)) * 90 / t), xga: r2(sum(os, o => num(o.against?.xG)) * 90 / t) } : null; };
  const gameState = { leading: pick(['Goal diff +1', 'Goal diff > +1']), level: pick(['Goal diff 0']), trailing: pick(['Goal diff -1', 'Goal diff < -1']) };

  // seuraava ottelu ja vastustajan ennakko
  const nextD = (eplLeague.dates || []).filter(d => !(d.isResult === true || d.isResult === 'true') && (d.h?.title === FOCUS.team || d.a?.title === FOCUS.team))
    .sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)))[0];
  let next = null;
  if (nextD) {
    const home = nextD.h.title === FOCUS.team;
    const oppTitle = home ? nextD.a.title : nextD.h.title;
    const opp = eplLeague.rows.find(r => r.title === oppTitle);
    next = { date: String(nextD.datetime).replace(' ', 'T'), home, opp: oppTitle, forecast: nextD.forecast ? { w: r2(num(home ? nextD.forecast.w : nextD.forecast.l)), d: r2(num(nextD.forecast.d)), l: r2(num(home ? nextD.forecast.l : nextD.forecast.w)) } : null,
      oppStyle: opp?.style || null, oppRead: opp?.read || null, oppP: opp?.p || null, watch: opp ? watchList(row, opp) : [] };
  }

  // manageriaikakaudet
  const eras = await buildEras(prev, row.td);

  return {
    team: FOCUS.team, short: FOCUS.short, abbr: FOCUS.abbr, color: FOCUS.color, league: FOCUS.league,
    rank: row.rank, gp: row.m.gp, pts: row.m.pts, xpts: r2(row.m.xpts, 1), gf: row.m.gf, ga: row.m.ga,
    record: `${row.m.w}-${row.m.d}-${row.m.l}`, p: row.p, style: row.style, read: row.read,
    trend, matches, formations, gameState, next, eras,
  };
}

function watchList(us, opp) {
  const P = opp.p, U = us.p, M = opp.m, out = [];
  const pct = (v) => `${Math.round(v * 100)}%`;
  if (P.press >= 65) out.push('They press high: does United build short from the keeper or go long over the press?');
  else if (P.press != null && P.press <= 35) out.push('They sit off and let United have the ball: watch how United break down a settled block, through the middle or with crosses.');
  if (M.counters != null && P.counters >= 65) out.push(`${pct(M.counters)} of their xG comes from fast attacks: who stays back when United lose the ball?`);
  if (M.setpieces != null && P.setpieces >= 65) out.push(`Set pieces make up ${pct(M.setpieces)} of their xG: watch United’s marking at corners and free kicks.`);
  if (U.defence != null && U.defence <= 40) out.push('United concede a lot of good chances: watch the space behind the full-backs or wing-backs.');
  if (P.territory >= 65 && out.length < 3) out.push('They like to keep the ball in your half: can United’s press force them long?');
  if (P.quality >= 70 && out.length < 3) out.push('They are patient and wait for clear chances: watch how often they recycle the ball instead of shooting.');
  if (out.length < 3) out.push('Count how many of United’s shots come from inside the box. The good teams get most of theirs there.');
  return out.slice(0, 3);
}

async function buildEras(prev, currentTd) {
  const cache = new Map((prev?.focus?.eras?.seasons || []).map(s => [s.season, s]));
  const seasons = [];
  for (let y = ERA_FIRST_SEASON; y <= SEASON; y++) {
    let s = y < SEASON ? cache.get(y) : null;
    if (!s) {
      const td = y === SEASON && currentTd ? currentTd : await track(`Understat ${FOCUS.team} ${y}`, () => usTeam(FOCUS.team, y));
      if (td) {
        const ms = (td.dates || []).filter(d => d.isResult === true || d.isResult === 'true').map(d => {
          const home = d.h?.title === FOCUS.team;
          return [String(d.datetime).slice(0, 10), r2(num(home ? d.xG?.h : d.xG?.a)), r2(num(home ? d.xG?.a : d.xG?.h)), num(home ? d.goals?.h : d.goals?.a), num(home ? d.goals?.a : d.goals?.h)];
        });
        s = { season: y, matches: ms };
      }
    }
    if (s) seasons.push(s);
  }
  const all = seasons.flatMap(s => s.matches).sort((a, b) => a[0].localeCompare(b[0]));
  const mgrs = MANAGERS.slice().sort((a, b) => a.from.localeCompare(b.from));
  const eras = [];
  for (let i = 0; i < mgrs.length; i++) {
    const from = mgrs[i].from, to = mgrs[i + 1]?.from || '9999';
    const ms = all.filter(m => m[0] >= from && m[0] < to);
    if (ms.length < 6) continue;
    const pts = sum(ms, m => (m[3] > m[4] ? 3 : m[3] === m[4] ? 1 : 0));
    eras.push({ name: mgrs[i].name, from: ms[0][0], to: ms[ms.length - 1][0], games: ms.length, xg: r2(sum(ms, m => m[1]) / ms.length), xga: r2(sum(ms, m => m[2]) / ms.length), ppg: r2(pts / ms.length) });
  }
  return { list: eras, seasons };
}

// ---------- ESPN + FPL -varalähteen apurit ----------
const CACHE_OUT = `${dirname(OUT)}/cache.json`;
const getJSON = async (url) => JSON.parse(await fetchRaw(url, { Accept: 'application/json' }));
function openCtx() {
  return { getJSON, track, pool, status, percentile, r2, num, norm, SEASON, NOW, LAB_LEAGUES, FOCUS, MANAGERS, ERA_FIRST_SEASON };
}
// Otteluiden välimuisti julkaistaan sivustolle (lab/cache.json), jotta seuraava ajo hakee vain uudet ottelut.
async function loadCache(file = 'cache.json', localIn = CACHE_IN) {
  try {
    if (localIn) return JSON.parse(await readFile(localIn, 'utf8'));
    const url = (file === 'cache.json' && process.env.LAB_CACHE_URL) || (() => {
      const [owner, repo] = String(process.env.GITHUB_REPOSITORY || '').split('/');
      if (!owner || !repo) return null;
      const host = `${owner.toLowerCase()}.github.io`;
      return repo.toLowerCase() === host ? `https://${host}/lab/${file}` : `https://${host}/${repo}/lab/${file}`;
    })();
    if (!url) return null;
    const c = await getJSON(url);
    console.log(`${file}: loaded from the live site`);
    return c;
  } catch (e) { console.log(`${file}: none yet (${String(e.message).slice(0, 40)})`); return null; }
}

// ---------- main ----------
async function footballMain() {
  let prev = null;
  if (PREV) { try { prev = JSON.parse(await readFile(PREV, 'utf8')); } catch { prev = null; } }
  await mkdir(dirname(OUT), { recursive: true }).catch(() => {});

  if (prev?.generatedAt && !FORCE) {
    const ageH = (NOW - new Date(prev.generatedAt)) / 3600000;
    if (ageH < REFRESH_HOURS) {
      await writeFile(OUT, JSON.stringify(prev));
      if (prev.source === 'open') { const c = await loadCache(); if (c) await writeFile(CACHE_OUT, JSON.stringify(c)); }
      console.log(`Lab data is ${ageH.toFixed(1)} h old (refresh every ${REFRESH_HOURS} h). Reused it.`);
      return;
    }
  }

  console.log(`Building Lab data for season ${SEASON}/${String(SEASON + 1).slice(2)} at ${NOW.toISOString()}`);
  const fpl = await track('FPL bootstrap-static', async () => JSON.parse(await fetchRaw('https://fantasy.premierleague.com/api/bootstrap-static/', { Accept: 'application/json' })));
  const leagues = [];
  // Understat kokeillaan ensimmäisellä sarjalla. Jos se ei vastaa, käytetään ESPN + FPL -varalähdettä.
  const first = await buildLeague(LAB_LEAGUES[0], true);
  if (first) { leagues.push(first); for (const L of LAB_LEAGUES.slice(1)) leagues.push(await buildLeague(L, true)); }
  else {
    console.log('Understat is not answering. Building the Lab from ESPN and Fantasy Premier League instead.');
    const prevCache = await loadCache();
    const res = await buildOpen(openCtx(), prev?.source === 'open' ? prev : null, prevCache, fpl);
    if (res) {
      await writeFile(OUT, JSON.stringify(res.out));
      await writeFile(CACHE_OUT, JSON.stringify(res.cache));
      const ok = status.filter(s => s.ok).length;
      console.log(`Done (ESPN + FPL): ${ok}/${status.length} steps ok, ${res.out.leagues.length} leagues, ${res.nPlayers} players, ${res.out.focus?.matches?.length ?? 0} ${FOCUS.short} matches. Wrote ${OUT} (${Math.round(JSON.stringify(res.out).length / 1024)} kB), cache ${Math.round(JSON.stringify(res.cache).length / 1024)} kB`);
      for (const s of status.filter(s => !s.ok)) console.log(`  failed: ${s.name}${s.error ? ` (${s.error})` : ''}`);
      return;
    }
  }

  if (!leagues.some(Boolean)) {
    if (prev) {
      prev.stale = true; prev.status = status;
      await writeFile(OUT, JSON.stringify(prev));
      console.log('All data sources failed. Kept the previous Lab data.');
      return;
    }
    await writeFile(OUT, JSON.stringify({ generatedAt: null, season: SEASON, leagues: [], players: [], focus: null, status }));
    console.log('All data sources failed and there is no previous data.');
    return;
  }

  const epl = leagues.find(l => l?.L.key === FOCUS.league);
  const focus = epl ? await buildFocus(epl, prev) : prev?.focus || null;
  const players = buildPlayers(leagues, fpl);

  // tyylivastineet kaikista sarjoista
  const allRows = leagues.filter(Boolean).flatMap(l => l.rows.map(r => ({ ...r, lg: l.L.key, lgName: l.L.name })));
  const styleKeys = ['press', 'territory', 'quality', 'box', 'setpieces', 'counters', 'attack', 'defence'];
  const similar = (r) => {
    const keys = styleKeys.filter(k => r.p[k] != null);
    return allRows.filter(o => o.title !== r.title).map(o => {
      const ks = keys.filter(k => o.p[k] != null);
      if (ks.length < 4) return null;
      const d = Math.sqrt(sum(ks, k => (r.p[k] - o.p[k]) ** 2));
      return { team: o.title, lg: o.lgName, sim: Math.max(0, Math.round(100 * (1 - d / (Math.sqrt(ks.length) * 100)))) };
    }).filter(Boolean).sort((a, b) => b.sim - a.sim).slice(0, 3);
  };

  const out = {
    generatedAt: NOW.toISOString(), season: SEASON, seasonLabel: `${SEASON}/${String(SEASON + 1).slice(2)}`,
    leagues: leagues.filter(Boolean).map(l => ({
      key: l.L.key, name: l.L.name, short: l.L.short,
      teams: l.rows.map(r => ({
        title: r.title, rank: r.rank, gp: r.m.gp, w: r.m.w, d: r.m.d, l: r.m.l, gf: r.m.gf, ga: r.m.ga, pts: r.m.pts, xpts: r2(r.m.xpts, 1),
        xg: r2(r.m.xg, 1), xga: r2(r.m.xga, 1), ppda: r2(r.m.press, 1), territory: r2(r.m.territory, 3),
        quality: r2(r.m.quality, 3), box: r2(r.m.box, 3), setpieces: r2(r.m.setpieces, 3), counters: r2(r.m.counters, 3),
        fastAgainst: r2(r.m.fastXgAgainstShare, 3), spAgainst: r2(r.m.spXgAgainstPerGame, 2), deep: r.m.deep, deepA: r.m.deepA,
        p: r.p, style: r.style, read: r.read, similar: similar(r),
      })),
    })),
    players: packPlayers(players),
    focus,
    status,
  };
  await writeFile(OUT, JSON.stringify(out));
  const ok = status.filter(s => s.ok).length;
  console.log(`Done: ${ok}/${status.length} requests ok, ${out.leagues.length} leagues, ${players.length} players, ${focus?.matches?.length ?? 0} ${FOCUS.short} matches. Wrote ${OUT} (${Math.round(JSON.stringify(out).length / 1024)} kB)`);
  for (const s of status.filter(s => !s.ok)) console.log(`  failed: ${s.name}${s.error ? ` (${s.error})` : ''}`);
}

// ---------- jääkiekko ----------
async function hockeyMain() {
  const HOUT = `${dirname(OUT)}/hockey.json`, HCACHE = `${dirname(OUT)}/hockey-cache.json`;
  const prev = await loadCache('hockey.json', HOCKEY_IN);
  if (prev?.generatedAt && !FORCE) {
    const ageH = (NOW - new Date(prev.generatedAt)) / 3600000;
    if (ageH < REFRESH_HOURS) {
      await writeFile(HOUT, JSON.stringify(prev));
      const c = await loadCache('hockey-cache.json', HOCKEY_CACHE_IN); if (c) await writeFile(HCACHE, JSON.stringify(c));
      console.log(`Hockey Lab data is ${ageH.toFixed(1)} h old. Reused it.`);
      return;
    }
  }
  const res = await buildHockey({ getJSON, pool, percentile, r2, NOW }, await loadCache('hockey-cache.json', HOCKEY_CACHE_IN));
  if (!res) {
    if (prev) { await writeFile(HOUT, JSON.stringify(prev)); console.log('Hockey sources failed. Kept the previous hockey data.'); }
    else console.log('Hockey sources failed and there is no previous hockey data.');
    return;
  }
  await writeFile(HOUT, JSON.stringify(res.out));
  await writeFile(HCACHE, JSON.stringify(res.cache));
  const st = res.out.status, ok = st.filter(s => s.ok).length;
  console.log(`Hockey done: ${ok}/${st.length} steps ok, ${res.out.leagues.map(l => `${l.key} ${l.teams.length} teams`).join(', ')}, ${res.out.players.rows.length} players, ${res.out.focus?.games?.length ?? 0} Blackhawks games. ${Math.round(JSON.stringify(res.out).length / 1024)} kB, cache ${Math.round(JSON.stringify(res.cache).length / 1024)} kB`);
  for (const s of st.filter(s => !s.ok)) console.log(`  failed: ${s.name}${s.error ? ` (${s.error})` : ''}`);
}

async function main() {
  await mkdir(dirname(OUT), { recursive: true }).catch(() => {});
  if (!SKIP_FOOTBALL) { try { await footballMain(); } catch (e) { console.error('Football Lab failed:', e); } }
  if (!SKIP_HOCKEY) { console.log('--- Hockey ---'); try { await hockeyMain(); } catch (e) { console.error('Hockey Lab failed:', e); } }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
export { main };
