// Rink & Pitch – ottelukohtaiset pelipaidat (kits.json).
// Kun kokoonpanot julkistetaan (noin tunti ennen avausta), Sofascoren kokoonpanodata kertoo,
// minkä värisissä paidoissa kumpikin joukkue ja maalivahdit pelaavat. Haetaan otteluille,
// jotka alkavat kahden tunnin sisällä tai ovat päättyneet alle kolme tuntia sitten.
// Jos Sofascore ei vastaa (se torjuu toisinaan pilvipalvelimet), sovellus käyttää seurojen värejä.
import { writeFile } from 'node:fs/promises';
import { nm, core } from './projections.mjs';

const SOFA = 'https://api.sofascore.com/api/v1';
const HOUR = 3600000;
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-GB,en;q=0.9',
  Origin: 'https://www.sofascore.com',
  Referer: 'https://www.sofascore.com/',
};
async function sofa(path) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(`${SOFA}${path}`, { headers: HEADERS, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
const hex = (x) => (/^[0-9a-f]{6}$/i.test(String(x || '').replace('#', '')) ? `#${String(x).replace('#', '').toLowerCase()}` : null);
function same(a, b) {
  const A = nm(a), B = nm(b); if (!A || !B) return false;
  if (A === B) return true;
  const ca = core(a), cb = core(b);
  if (ca && ca === cb) return true;
  return ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca));
}
const kitOf = (side) => {
  const p = side?.playerColor || {}, g = side?.goalkeeperColor || {};
  const shirt = hex(p.primary);
  if (!shirt) return null;
  return { shirt, num: hex(p.number) || null, ring: hex(p.outline) || null, gk: hex(g.primary) || null, gkNum: hex(g.number) || null };
};

export async function buildKits({ data, outDir, fetchJSON, site, now = new Date(), schedGames = [] }) {
  let prev = null;
  if (site) { try { prev = await fetchJSON(`${site}/kits.json`); } catch { prev = null; } }
  const games = {};
  for (const [k, v] of Object.entries(prev?.games || {})) if (now - new Date(v.t) < 3 * 24 * HOUR) games[k] = v;

  // ottelut: jalkapallo, avaus kahden tunnin sisällä tai päättynyt alle kolme tuntia sitten
  const cand = new Map();
  const consider = (g) => {
    if (!g?.lg || g.lg === 'nhl' || g.lg === 'liiga' || !g.t) return;
    const dt = new Date(g.t) - now;
    if (dt > 2 * HOUR || dt < -3 * HOUR) return;
    const key = `${g.lg}_${g.id}`;
    if (games[key]?.h && games[key]?.a) return; // jo tiedossa
    cand.set(key, g);
  };
  for (const L of Object.values(data.football?.leagues || {})) for (const g of L.games || []) consider(g);
  for (const g of schedGames) consider(g);
  if (!cand.size) { await writeFile(`${outDir}/kits.json`, JSON.stringify({ gen: now.toISOString(), games })); return `kits ${Object.keys(games).length} kept, none due`; }

  // Sofascoren päivän ottelut (UTC-päivät)
  const days = [...new Set([...cand.values()].map(g => new Date(g.t).toISOString().slice(0, 10)))];
  const events = [];
  let err = null;
  for (const d of days) {
    try { const j = await sofa(`/sport/football/scheduled-events/${d}`); events.push(...(j.events || [])); } catch (e) { err = e.message; }
  }
  if (!events.length) { await writeFile(`${outDir}/kits.json`, JSON.stringify({ gen: now.toISOString(), games, err })); return `kits: Sofascore not reachable (${err || 'no events'})`; }

  let found = 0, tried = 0;
  for (const [key, g] of cand) {
    const t = new Date(g.t).getTime();
    const ev = events.find(e => Math.abs(e.startTimestamp * 1000 - t) <= 20 * 60000 && same(e.homeTeam?.name, g.home?.name) && same(e.awayTeam?.name, g.away?.name))
      || events.find(e => Math.abs(e.startTimestamp * 1000 - t) <= 20 * 60000 && (same(e.homeTeam?.shortName, g.home?.short || g.home?.name) && same(e.awayTeam?.shortName, g.away?.short || g.away?.name)));
    if (!ev) continue;
    tried++;
    try {
      const j = await sofa(`/event/${ev.id}/lineups`);
      const h = kitOf(j.home), a = kitOf(j.away);
      if (h && a) { games[key] = { t: g.t, sofa: ev.id, confirmed: !!j.confirmed, h, a }; found++; }
    } catch (e) { err = e.message; }
  }
  await writeFile(`${outDir}/kits.json`, JSON.stringify({ gen: now.toISOString(), games, ...(err ? { err } : {}) }));
  return `kits ${found}/${cand.size} games (${tried} matched on Sofascore${err ? `, last error ${err}` : ''})`;
}
