// Rink & Pitch – päiväkohtaiset tulokset ja joukkueiden otteluohjelmat.
// days/YYYY-MM-DD.json: kaikki päivän ottelut Suomen ajan mukaan (kaudenalusta 30 päivää eteenpäin)
// days/index.json:      ottelumäärät päivittäin ja sarjoittain (päivänvalitsinta varten)
// teams/<avain>.json:   joukkueen kaikki ottelut tällä aikavälillä
// Menneet päivät haetaan vain kerran: ne säilyvät arkistossa days/archive.json julkaistulla sivustolla.

import { writeFile, mkdir } from 'node:fs/promises';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const DAY = 86400000, HOUR = 3600000;
const TZ = 'Europe/Helsinki';
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const localDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
export const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
export const teamKey = (lg, t) => (lg === 'nhl' ? `h_${slug(t.name)}` : lg === 'liiga' ? `l_${slug(t.name)}` : t.id ? `f_${t.id}` : `f_${slug(t.name)}`);

function siteBase() {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const [owner, repo] = String(process.env.GITHUB_REPOSITORY || '').split('/');
  if (!owner || !repo) return null;
  const host = `${owner.toLowerCase()}.github.io`;
  return repo.toLowerCase() === host ? `https://${host}` : `https://${host}/${repo}`;
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } }));
}
const slim = (g) => {
  const side = (t) => ({ id: t.id ?? null, name: t.name, short: t.short, abbr: t.abbr ?? null, logo: t.logo ?? null, score: t.score ?? null, ...(t.pens != null ? { pens: t.pens } : {}) });
  return { id: String(g.id), lg: g.lg, t: g.t, s: g.s, done: !!g.done, d: g.d || '', note: g.note || undefined, round: g.round || undefined, home: side(g.home), away: side(g.away) };
};

export async function fetchSchedule({ fetchJSON, now = new Date(), leagues, normEspnEvent }) {
  const site = siteBase();
  let prev = null;
  if (site) { try { prev = await fetchJSON(`${site}/days/archive.json`); } catch { prev = null; } }
  const src = prev?.v === 1 ? prev.src || {} : {};
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const start = Math.max(Date.UTC(m >= 7 ? y : y - 1, 7, 1), now.getTime() - 160 * DAY);
  const end = now.getTime() + 30 * DAY;
  const today = Date.UTC(y, now.getUTCMonth(), now.getUTCDate());
  const refreshFuture = !prev?.futureGen || now - new Date(prev.futureGen) > 6 * HOUR;
  const paths = [...leagues.map(L => [`soccer/${L.key}`, L.key]), ['hockey/nhl', 'nhl']];
  const tasks = [];
  for (let t = Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth(), new Date(start).getUTCDate()); t <= end; t += DAY) {
    const d = ymd(t);
    for (const [path, lg] of paths) {
      const have = src[d]?.[lg];
      const near = t >= today - 2 * DAY && t <= today + 2 * DAY;
      if (near || (t > today + 2 * DAY && (refreshFuture || !have)) || (t < today - 2 * DAY && !have)) tasks.push({ d, path, lg });
    }
  }
  let ok = 0, fail = 0;
  await pool(tasks, 6, async ({ d, path, lg }) => {
    try {
      const j = await fetchJSON(`${ESPN}/${path}/scoreboard?dates=${d}`);
      (src[d] ||= {})[lg] = (j.events || []).map(e => slim(normEspnEvent(e, lg)));
      ok++;
    } catch { fail++; }
  });
  // vanhat päivät pois arkistosta
  for (const d of Object.keys(src)) { const t = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)); if (t < start - DAY || t > end + DAY) delete src[d]; }
  return { src, start, end, prev, refreshFuture, fetched: ok, failed: fail };
}

// build-data.mjs käyttää tätä: sarjan ottelut aikaväliltä päiväkohtaisista hauista
export function scheduleGames(S, lg, from, to) {
  const out = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t <= to.getTime(); t += DAY) for (const g of S.src[ymd(t)]?.[lg] || []) out.push(g);
  return [...new Map(out.map(g => [g.id, g])).values()];
}

export async function writeSchedule(S, { outDir, now = new Date(), liigaAll }) {
  const { src, start, end, prev, refreshFuture } = S;

  // kaikki ottelut yhteen ja Suomen ajan päiviin
  const all = new Map();
  for (const byLg of Object.values(src)) for (const list of Object.values(byLg)) for (const g of list) all.set(`${g.lg}_${g.id}`, g);
  for (const g of liigaAll || []) { const t = new Date(g.t).getTime(); if (t >= start && t <= end) all.set(`liiga_${g.id}`, slim({ ...g, lg: 'liiga' })); }
  const days = {};
  for (const g of all.values()) { if (!g.t) continue; (days[localDay(g.t)] ||= []).push(g); }
  await mkdir(`${outDir}/days`, { recursive: true });
  await mkdir(`${outDir}/teams`, { recursive: true });
  const index = {};
  for (const [d, list] of Object.entries(days)) {
    list.sort((a, b) => new Date(a.t) - new Date(b.t));
    await writeFile(`${outDir}/days/${d}.json`, JSON.stringify({ date: d, games: list }));
    const c = {}; for (const g of list) c[g.lg] = (c[g.lg] || 0) + 1; index[d] = c;
  }
  await writeFile(`${outDir}/days/index.json`, JSON.stringify({ gen: now.toISOString(), today: localDay(now), days: index }));

  // joukkueet
  const teams = new Map();
  for (const g of all.values()) for (const t of [g.home, g.away]) {
    const k = teamKey(g.lg, t);
    if (!teams.has(k)) teams.set(k, { key: k, name: t.name, short: t.short, abbr: t.abbr, logo: t.logo, sport: g.lg === 'nhl' || g.lg === 'liiga' ? 'hockey' : 'football', lgs: {}, games: [] });
    const T = teams.get(k);
    if (!T.logo && t.logo) T.logo = t.logo;
    T.lgs[g.lg] = (T.lgs[g.lg] || 0) + 1;
    T.games.push(g);
  }
  for (const T of teams.values()) {
    T.games.sort((a, b) => new Date(a.t) - new Date(b.t));
    T.lg = Object.entries(T.lgs).sort((a, b) => b[1] - a[1])[0][0];
    await writeFile(`${outDir}/teams/${T.key}.json`, JSON.stringify(T));
  }
  await writeFile(`${outDir}/days/archive.json`, JSON.stringify({ v: 1, gen: now.toISOString(), futureGen: refreshFuture ? now.toISOString() : prev?.futureGen, src }));
  return { fetched: S.fetched, failed: S.failed, days: Object.keys(days).length, teams: teams.size, games: all.size };
}
