// Rink & Pitch – viikkokatsaus suosikeista (weekly.json).
// Edellinen kokonainen viikko (ma–su Suomen aikaa): tulokset, maalit, parhaat pelaajat, xG (NHL),
// sarjasijoituksen muutos ja tämän viikon ottelut. Sijoitushistoria kulkee mukana julkaistulta sivustolta.
import { readFile, writeFile } from 'node:fs/promises';
import { slug } from './schedule-days.mjs';

const DAY = 86400000;
const TZ = 'Europe/Helsinki';
function helParts(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }).formatToParts(d).map(x => [x.type, x.value]));
  const off = (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(d.getTime() / 1000) * 1000) / 60000;
  return { y: +p.year, m: +p.month, d: +p.day, wd: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday), off };
}
const helDate = (d) => { const p = helParts(d); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
export function weekBounds(now) {
  const p = helParts(now);
  const thisMon = Date.UTC(p.y, p.m - 1, p.d - p.wd) - p.off * 60000;
  return { from: thisMon - 7 * DAY, to: thisMon, nextTo: thisMon + 7 * DAY };
}
async function readJSON(path) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } }
const rankOf = (txt) => { const m = String(txt || '').match(/(\d+)(st|nd|rd|th)/); return m ? +m[1] : null; };

function isOurs(F, t) {
  if (!t) return false;
  const ids = (F.ids || []).map(String);
  return ids.includes(String(t.id)) || ids.includes(String(t.abbr)) || slug(t.name) === slug(F.name);
}

export async function buildWeekly({ data, outDir, fetchJSON, site, now = new Date() }) {
  const { from, to, nextTo } = weekBounds(now);
  let prev = null;
  if (site) { try { prev = await fetchJSON(`${site}/weekly.json`); } catch { prev = null; } }
  const hist = { ...(prev?.hist || {}) };
  const today = helDate(now);
  hist[today] = Object.fromEntries((data.favorites || []).map(F => [F.key, F.pos ? { text: F.pos.text, pts: F.pos.pts, gp: F.pos.gp } : null]));
  for (const d of Object.keys(hist)) if (new Date(`${d}T12:00:00Z`) < now - 35 * DAY) delete hist[d];
  const snapAt = (key, t) => { const day = helDate(new Date(t)); const ds = Object.keys(hist).filter(d => d <= day).sort(); for (let i = ds.length - 1; i >= 0; i--) { const v = hist[ds[i]]?.[key]; if (v) return v; } return null; };

  const teams = [];
  for (const F of data.favorites || []) {
    const key = F.sport === 'hockey' ? `h_${slug(F.name)}` : `f_${F.ids?.[0]}`;
    const T = await readJSON(`${outDir}/teams/${key}.json`);
    const games = (T?.games || []).filter(g => g.s === 'post' && g.home?.score != null && new Date(g.t) >= from && new Date(g.t) < to).sort((a, b) => new Date(a.t) - new Date(b.t));
    const rec = { w: 0, d: 0, l: 0, otl: 0 };
    let gf = 0, ga = 0, xgf = 0, xga = 0, xgN = 0;
    const pl = new Map();
    const list = [];
    for (const g of games) {
      const home = isOurs(F, g.home);
      const us = home ? g.home : g.away, them = home ? g.away : g.home;
      const D = await readJSON(`${outDir}/games/${g.lg}_${g.id}.json`);
      const ot = /OT|SO|pen|AET/i.test(`${D?.status || ''} ${g.d || ''}`);
      const f = +us.score, a = +them.score;
      gf += f; ga += a;
      let res;
      if (f > a) { rec.w++; res = 'W'; } else if (f === a) { rec.d++; res = 'D'; } else if (F.sport === 'hockey' && ot) { rec.otl++; res = 'OTL'; } else { rec.l++; res = 'L'; }
      const side = home ? 'h' : 'a';
      for (const e of D?.events || []) {
        if (e.side !== side || e.kind !== 'goal') continue;
        const add = (n, k) => { if (!n) return; const x = pl.get(n) || { g: 0, a: 0 }; x[k]++; pl.set(n, x); };
        add(e.main, 'g');
        String(e.sub || '').split(/,\s*/).filter(s => s && !/^(penalty|own goal)$/i.test(s)).forEach(n => add(n, 'a'));
      }
      if (Array.isArray(D?.shots) && D.shots.length) {
        const me = home ? 0 : 1;
        for (const s of D.shots) { if (s[0] === me) xgf += s[3] || 0; else xga += s[3] || 0; }
        xgN++;
      }
      list.push({ id: g.id, lg: g.lg, t: g.t, home, opp: { name: them.name, short: them.short || them.name, abbr: them.abbr || '' }, gf: f, ga: a, res, ot });
    }
    const top = [...pl.entries()].map(([n, x]) => [n, x.g, x.a]).sort((p, q) => (q[1] + q[2]) - (p[1] + p[2]) || q[1] - p[1]).slice(0, 3);
    const next = (T?.games || []).filter(g => new Date(g.t) >= to && new Date(g.t) < nextTo).sort((a, b) => new Date(a.t) - new Date(b.t)).map(g => {
      const home = isOurs(F, g.home), us = home ? g.home : g.away, them = home ? g.away : g.home;
      return { id: g.id, lg: g.lg, t: g.t, s: g.s, home, opp: { name: them.name, short: them.short || them.name, abbr: them.abbr || '' }, gf: g.s === 'post' ? us.score : null, ga: g.s === 'post' ? them.score : null };
    });
    const before = snapAt(F.key, from - 1), after = snapAt(F.key, to - 1) || hist[today]?.[F.key];
    const n = games.length;
    const hockey = F.sport === 'hockey';
    const parts = [];
    if (!n) parts.push(`${F.short} did not play last week.`);
    else {
      const recTxt = hockey ? `${rec.w}-${rec.l}-${rec.otl}` : `${rec.w}-${rec.d}-${rec.l}`;
      parts.push(`${F.short} went ${recTxt} (${hockey ? 'W-L-OTL' : 'W-D-L'}) in ${n} game${n === 1 ? '' : 's'}, scoring ${gf} and conceding ${ga}.`);
      if (top.length) parts.push(`${top[0][0]} led the way with ${top[0][1]} goal${top[0][1] === 1 ? '' : 's'}${top[0][2] ? ` and ${top[0][2]} assist${top[0][2] === 1 ? '' : 's'}` : ''}.`);
      if (xgN === n && n) {
        const xf = xgf.toFixed(1), xa = xga.toFixed(1);
        let x = `Expected goals ${xf}–${xa}`;
        if (gf - xgf >= 1.5) x += ': they scored more than their chances suggested.';
        else if (gf - xgf <= -1.5) x += ': the chances were there, the finishing was not.';
        else if (xgf - xga >= 1) x += ': they created the better chances.';
        else if (xga - xgf >= 1) x += ': they were out-chanced.';
        else x += ': an even week on chances.';
        parts.push(x);
      }
    }
    const rb = rankOf(before?.text), ra = rankOf(after?.text);
    if (rb && ra && rb !== ra) parts.push(`${ra < rb ? 'Up' : 'Down'} from ${rb} to ${ra} (${after.text}).`);
    teams.push({ key: F.key, team: key, name: F.name, short: F.short, sport: F.sport, color: F.color, accent: F.accent, games: list, rec, gf, ga, xg: xgN === n && n ? [Math.round(xgf * 10) / 10, Math.round(xga * 10) / 10] : null, top, pos: F.pos?.text || after?.text || '', posPrev: before?.text || '', next, line: parts.join(' ') });
  }
  const out = { gen: now.toISOString(), from: new Date(from).toISOString(), to: new Date(to).toISOString(), teams, hist };
  await writeFile(`${outDir}/weekly.json`, JSON.stringify(out));
  return `weekly ${teams.map(t => `${t.key} ${t.games.length}`).join(' ')}`;
}
