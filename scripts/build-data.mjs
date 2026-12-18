// Rink & Pitch data builder
// Ajetaan GitHub Actionsissa ~15 min välein. Hakee kaiken datan palvelinpuolella
// (ei selaimen CORS-rajoituksia) ja kirjoittaa yhden data.json-tiedoston sovellukselle.
// Ei riippuvuuksia: vaatii vain Node 20+.

import { writeFile } from 'node:fs/promises';
import { FOOTBALL_LEAGUES, FAVORITES, FEEDS, ESPN_NEWS, KEYWORDS, LIIGA_GAMES } from './config.mjs';
import { buildGameDetails } from './game-details.mjs';
import { fetchSchedule, scheduleGames, writeSchedule } from './schedule-days.mjs';
import { buildExtras, nhlRoster } from './extras.mjs';
let SCHED = null; // päiväkohtaiset tulokset (ESPN ei enää hyväksy päivämääräväliä)

const OUT = process.argv[2] || 'data.json';
const NOW = new Date();
const DAY = 86400000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const status = [];

// ---------- helpers ----------
async function fetchRaw(url, { timeout = 15000, accept = '*/*' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, Accept: accept } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      await new Promise(r => setTimeout(r, 800));
    }
  }
  throw lastErr;
}
const fetchJSON = async (url) => JSON.parse(await fetchRaw(url, { accept: 'application/json' }));

async function track(name, fn) {
  const t0 = Date.now();
  try {
    const out = await fn();
    const count = Array.isArray(out) ? out.length : out && typeof out === 'object' ? Object.keys(out).length : 1;
    status.push({ name, ok: true, count, ms: Date.now() - t0 });
    return out;
  } catch (e) {
    status.push({ name, ok: false, error: String(e.message || e).slice(0, 160), ms: Date.now() - t0 });
    console.warn(`! ${name}: ${e.message || e}`);
    return null;
  }
}

async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; results[idx] = await fn(items[idx], idx); }
  });
  await Promise.all(workers);
  return results;
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10).replace(/-/g, '');
const isoDate = (d) => new Date(d).toISOString().slice(0, 10);
const num = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') v = v.value ?? v.displayValue; const n = Number(v); return Number.isFinite(n) ? n : null; };
const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const nhlSeasonId = () => { const y = NOW.getUTCFullYear(); const m = NOW.getUTCMonth() + 1; const start = m >= 8 ? y : y - 1; return `${start}${start + 1}`; };
const etDate = (offsetDays = 0) => { // NHL päivämäärät ovat USA:n itäistä aikaa
  const d = new Date(NOW.getTime() + offsetDays * DAY - 5 * 3600000);
  return isoDate(d);
};

// ---------- ESPN ----------
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const ESPN_V2 = 'https://site.api.espn.com/apis/v2/sports';

function espnSide(comps, ha) {
  const x = comps.find(t => t.homeAway === ha) || {};
  const tm = x.team || {};
  return {
    id: tm.id ? String(tm.id) : null,
    name: tm.displayName || tm.name || tm.shortDisplayName || '?',
    short: tm.shortDisplayName || tm.abbreviation || tm.displayName || '?',
    abbr: tm.abbreviation || null,
    logo: tm.logo || tm.logos?.[0]?.href || null,
    score: num(x.score),
    pens: num(x.shootoutScore),
    winner: !!x.winner,
  };
}

function normEspnEvent(ev, lg) {
  const c = ev.competitions?.[0] || {};
  const st = (c.status || ev.status || {}).type || {};
  const comps = c.competitors || [];
  let state = st.state || 'pre';
  const completed = !!st.completed;
  const detail = st.shortDetail || st.detail || st.description || '';
  if (/postpon|cancel|suspend|abandon/i.test(st.name || detail)) state = 'off';
  return {
    id: String(ev.id),
    lg,
    t: ev.date || c.date,
    s: state,
    done: completed && state === 'post',
    d: detail,
    home: espnSide(comps, 'home'),
    away: espnSide(comps, 'away'),
    round: c.notes?.[0]?.headline || ev.season?.slug || undefined,
  };
}

async function espnScoreboard(path, from, to, lg) {
  if (SCHED) { const gs = scheduleGames(SCHED, lg, from, to); if (gs.length) return gs; }
  // 1) date range in one request (normal case)
  let err = null;
  try {
    const j = await fetchJSON(`${ESPN}/${path}/scoreboard?dates=${ymd(from)}-${ymd(to)}&limit=500`);
    if (j.events?.length) return j.events.map(e => normEspnEvent(e, lg));
  } catch (e) { err = e; }
  // 2) fallback: short spans day by day, long spans just the current matchday
  const days = Math.round((to - from) / DAY);
  const out = [];
  if (days <= 7) {
    for (let t = from.getTime(); t <= to.getTime(); t += DAY) {
      try { const j = await fetchJSON(`${ESPN}/${path}/scoreboard?dates=${ymd(t)}`); (j.events || []).forEach(e => out.push(normEspnEvent(e, lg))); } catch (e) { err = e; }
    }
  } else {
    try { const j = await fetchJSON(`${ESPN}/${path}/scoreboard`); (j.events || []).forEach(e => out.push(normEspnEvent(e, lg))); } catch (e) { err = e; }
  }
  if (!out.length && err) throw err;
  return [...new Map(out.map(g => [g.id, g])).values()];
}

function espnStat(entry, ...names) {
  for (const n of names) {
    const s = (entry.stats || []).find(x => x.name === n || x.type === n || x.abbreviation === n);
    if (s) { const v = s.value ?? num(s.displayValue); if (v != null && Number.isFinite(Number(v))) return Number(v); }
  }
  return null;
}

async function espnStandings(path) {
  const j = await fetchJSON(`${ESPN_V2}/${path}/standings`);
  const groups = [];
  const walk = (node, depth = 0) => {
    if (node?.standings?.entries?.length) {
      const rows = node.standings.entries.map(e => {
        const tm = e.team || {};
        const gf = espnStat(e, 'pointsFor', 'F', 'GF');
        const ga = espnStat(e, 'pointsAgainst', 'A', 'GA');
        return {
          team: { id: tm.id ? String(tm.id) : null, name: tm.displayName || tm.name, short: tm.shortDisplayName || tm.abbreviation, abbr: tm.abbreviation, logo: tm.logos?.[0]?.href || tm.logo || null },
          rank: espnStat(e, 'rank', 'R'),
          gp: espnStat(e, 'gamesPlayed', 'GP'),
          w: espnStat(e, 'wins', 'W'),
          d: espnStat(e, 'ties', 'D', 'T'),
          l: espnStat(e, 'losses', 'L'),
          gf, ga,
          gd: espnStat(e, 'pointDifferential', 'GD') ?? (gf != null && ga != null ? gf - ga : null),
          pts: espnStat(e, 'points', 'P', 'PTS'),
          note: e.note ? { color: e.note.color, desc: e.note.description } : null,
        };
      });
      rows.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (b.pts ?? 0) - (a.pts ?? 0) || (b.gd ?? 0) - (a.gd ?? 0));
      rows.forEach((r, i) => { if (r.rank == null) r.rank = i + 1; });
      groups.push({ name: node.name || node.abbreviation || '', rows });
    }
    (node?.children || []).forEach(ch => walk(ch, depth + 1));
  };
  walk(j);
  return groups;
}

async function espnTeamSchedule(path, teamId) {
  const out = [];
  for (const q of ['', '?fixture=true']) {
    try {
      const j = await fetchJSON(`${ESPN}/${path}/teams/${teamId}/schedule${q}`);
      (j.events || []).forEach(e => out.push(normEspnEvent(e, e.league?.slug || path.split('/')[1])));
    } catch { /* ok */ }
  }
  return out;
}

// ---------- form / hot & cold ----------
function buildForm(games, scoreFn) {
  const teams = new Map();
  const done = games.filter(g => g.done && g.home.score != null && g.away.score != null).sort((a, b) => new Date(a.t) - new Date(b.t));
  for (const g of done) {
    for (const side of ['home', 'away']) {
      const me = g[side], op = g[side === 'home' ? 'away' : 'home'];
      const key = me.id || me.name;
      if (!teams.has(key)) teams.set(key, { team: { id: me.id, name: me.name, short: me.short, abbr: me.abbr, logo: me.logo }, res: [] });
      const r = scoreFn(me, op, g);
      teams.get(key).res.push({ r, gf: me.score, ga: op.score, t: g.t, opp: op.short || op.name, home: side === 'home' });
    }
  }
  return teams;
}

const soccerResult = (me, op) => (me.score > op.score ? 'W' : me.score < op.score ? 'L' : 'D');
const soccerPts = { W: 3, D: 1, L: 0 };

function hotCold(teams, n, ptsMap, minGames) {
  const list = [...teams.values()].filter(t => t.res.length >= minGames).map(t => {
    const last = t.res.slice(-n);
    const pts = last.reduce((s, x) => s + (ptsMap[x.r] ?? 0), 0);
    const gd = last.reduce((s, x) => s + x.gf - x.ga, 0);
    return { team: t.team, form: last.map(x => x.r).join(''), pts, max: last.length * Math.max(...Object.values(ptsMap)), gd, gp: last.length };
  });
  list.sort((a, b) => b.pts / b.max - a.pts / a.max || b.gd - a.gd);
  return { hot: list.slice(0, 3), cold: list.slice(-3).reverse() };
}

function streaks(teams) {
  const out = [];
  for (const t of teams.values()) {
    const rs = t.res.map(x => x.r);
    let unbeaten = 0; for (let i = rs.length - 1; i >= 0 && rs[i] !== 'L'; i--) unbeaten++;
    let winless = 0; for (let i = rs.length - 1; i >= 0 && rs[i] !== 'W'; i--) winless++;
    let cs = t.res.filter(x => x.ga === 0).length;
    out.push({ team: t.team, unbeaten, winless, cleanSheets: cs, games: rs.length, gf: t.res.reduce((s, x) => s + x.gf, 0), ga: t.res.reduce((s, x) => s + x.ga, 0) });
  }
  return out;
}

// ---------- football ----------
async function buildFootball() {
  const from = new Date(NOW.getTime() - 42 * DAY);
  const to = new Date(NOW.getTime() + 10 * DAY);
  const showFrom = NOW.getTime() - 8 * DAY;
  const leagues = {};

  await pool(FOOTBALL_LEAGUES, 4, async (L) => {
    const games = (await track(`ESPN scores ${L.short}`, () => espnScoreboard(`soccer/${L.key}`, from, to, L.key))) || [];
    const standings = (await track(`ESPN table ${L.short}`, () => espnStandings(`soccer/${L.key}`))) || [];
    const teams = buildForm(games, soccerResult);
    const hc = L.cup ? { hot: [], cold: [] } : hotCold(teams, 5, soccerPts, 4);
    // form string per team (for tables)
    const form = {};
    for (const [k, t] of teams) form[k] = t.res.slice(-5).map(x => x.r).join('');
    leagues[L.key] = {
      key: L.key, name: L.name, short: L.short, cup: !!L.cup, totalGames: L.games || null,
      games: games.filter(g => new Date(g.t).getTime() >= showFrom).sort((a, b) => new Date(a.t) - new Date(b.t)),
      standings, form, hot: hc.hot, cold: hc.cold,
      _all: games, _teams: teams,
    };
  });
  return leagues;
}

function footballInsights(leagues) {
  const out = [];
  const domestic = FOOTBALL_LEAGUES.filter(l => !l.cup && leagues[l.key]?.standings?.length);

  // Cross-league goal rate (season, from tables)
  const rates = [];
  for (const L of domestic) {
    const rows = leagues[L.key].standings.flatMap(g => g.rows);
    const gf = rows.reduce((s, r) => s + (r.gf || 0), 0);
    const gp = rows.reduce((s, r) => s + (r.gp || 0), 0);
    const draws = rows.reduce((s, r) => s + (r.d || 0), 0);
    if (gp > 0) rates.push({ league: L.name, short: L.short, gpg: round(gf / (gp / 2), 2), drawPct: round((draws / 2) / (gp / 2) * 100, 0), matches: Math.round(gp / 2) });
  }
  // home win % from recent games
  for (const r of rates) {
    const L = domestic.find(l => l.name === r.league);
    const g = leagues[L.key]._all.filter(x => x.done && x.home.score != null);
    if (g.length >= 10) {
      r.homeWinPct = round(g.filter(x => x.home.score > x.away.score).length / g.length * 100, 0);
      r.recentGpg = round(g.reduce((s, x) => s + x.home.score + x.away.score, 0) / g.length, 2);
    }
  }
  rates.sort((a, b) => b.gpg - a.gpg);

  if (rates.length >= 2) {
    const top = rates[0], low = rates[rates.length - 1];
    out.push({ sport: 'football', group: 'Across Europe', kind: 'rate', title: `${top.league} is the goal fest`, value: `${top.gpg}`, unit: 'goals per game',
      detail: `${top.league} averages ${top.gpg} goals a game this season. ${low.league} is the tightest at ${low.gpg}.` });
    const drawy = [...rates].sort((a, b) => b.drawPct - a.drawPct)[0];
    out.push({ sport: 'football', group: 'Across Europe', kind: 'rate', title: `Draw capital: ${drawy.league}`, value: `${drawy.drawPct}%`, unit: 'of matches drawn',
      detail: `${drawy.drawPct}% of ${drawy.league} matches have ended level, the highest share among the leagues you follow.` });
    const hw = rates.filter(r => r.homeWinPct != null).sort((a, b) => b.homeWinPct - a.homeWinPct);
    if (hw.length >= 2) out.push({ sport: 'football', group: 'Across Europe', kind: 'rate', title: `Home comforts in ${hw[0].league}`, value: `${hw[0].homeWinPct}%`, unit: 'home wins, last 6 weeks',
      detail: `Home sides have won ${hw[0].homeWinPct}% of ${hw[0].league} games in the last six weeks. In ${hw[hw.length - 1].league} it is only ${hw[hw.length - 1].homeWinPct}%.` });
  }

  for (const L of domestic) {
    const lg = leagues[L.key];
    const rows = lg.standings[0]?.rows || [];
    if (rows.length < 6) continue;

    // Points vs goal difference rank: who is outperforming their numbers?
    const byGd = [...rows].sort((a, b) => (b.gd ?? 0) - (a.gd ?? 0));
    const gdRank = new Map(byGd.map((r, i) => [r.team.name, i + 1]));
    const diffs = rows.map(r => ({ r, diff: gdRank.get(r.team.name) - r.rank }));
    const over = [...diffs].sort((a, b) => b.diff - a.diff)[0];
    const under = [...diffs].sort((a, b) => a.diff - b.diff)[0];
    if (over && over.diff >= 3) out.push({ sport: 'football', group: L.name, kind: 'luck', title: `${over.r.team.short} are punching above their numbers`, value: `${ord(over.r.rank)}`, unit: `but ${ord(gdRank.get(over.r.team.name))} on goal difference`,
      detail: `${over.r.team.name} sit ${ord(over.r.rank)} with a goal difference of ${fmtSigned(over.r.gd)}, which ranks only ${ord(gdRank.get(over.r.team.name))}. Tight wins are carrying them, and that rarely lasts.` });
    if (under && under.diff <= -3) out.push({ sport: 'football', group: L.name, kind: 'luck', title: `${under.r.team.short} deserve better`, value: `${ord(under.r.rank)}`, unit: `but ${ord(gdRank.get(under.r.team.name))} on goal difference`,
      detail: `${under.r.team.name} have a goal difference of ${fmtSigned(under.r.gd)}, ${ord(gdRank.get(under.r.team.name))} best in the league, yet sit ${ord(under.r.rank)}. Expect them to climb.` });

    // Title race and pace
    const [a, b] = rows;
    if (a?.gp && L.games && a.gp < L.games) {
      const pace = Math.round(a.pts / a.gp * L.games);
      out.push({ sport: 'football', group: L.name, kind: 'pace', title: `${a.team.short} on course for ${pace} points`, value: `${pace}`, unit: `point pace over ${L.games} games`,
        detail: `${a.team.name} lead on ${a.pts} points from ${a.gp} games${b ? `, ${a.pts - b.pts} clear of ${b.team.short}` : ''}. That is ${round(a.pts / a.gp, 2)} points per game.` });
    }

    // Streaks in the recent window
    const st = streaks(lg._teams);
    const unb = [...st].sort((x, y) => y.unbeaten - x.unbeaten)[0];
    if (unb && unb.unbeaten >= 5) out.push({ sport: 'football', group: L.name, kind: 'streak', title: `${unb.team.short}: ${unb.unbeaten} unbeaten`, value: `${unb.unbeaten}`, unit: 'games without defeat',
      detail: `${unb.team.name} have not lost in their last ${unb.unbeaten} matches in this competition.` });
    const wl = [...st].sort((x, y) => y.winless - x.winless)[0];
    if (wl && wl.winless >= 5) out.push({ sport: 'football', group: L.name, kind: 'streak', title: `${wl.team.short} can’t buy a win`, value: `${wl.winless}`, unit: 'games without a win',
      detail: `${wl.team.name} are winless in ${wl.winless} straight matches.` });
    const cs = [...st].sort((x, y) => y.cleanSheets - x.cleanSheets)[0];
    if (cs && cs.cleanSheets >= 3) out.push({ sport: 'football', group: L.name, kind: 'defence', title: `${cs.team.short} keep slamming the door`, value: `${cs.cleanSheets}`, unit: `clean sheets in last ${cs.games}`,
      detail: `${cs.team.name} have kept ${cs.cleanSheets} clean sheets in their last ${cs.games} league games.` });

    // Biggest recent result
    const big = lg._all.filter(g => g.done && g.home.score != null).sort((x, y) => Math.abs(y.home.score - y.away.score) - Math.abs(x.home.score - x.away.score) || (y.home.score + y.away.score) - (x.home.score + x.away.score))[0];
    if (big && Math.abs(big.home.score - big.away.score) >= 4) out.push({ sport: 'football', group: L.name, kind: 'result', title: `Thrashing of the month`, value: `${big.home.score}-${big.away.score}`, unit: `${big.home.short} v ${big.away.short}`,
      detail: `${big.home.name} ${big.home.score}-${big.away.score} ${big.away.name} on ${fmtDay(big.t)} is the biggest margin in the last six weeks.` });

    // Relegation line
    const n = rows.length;
    const dropLine = L.key === 'eng.2' ? n - 3 : L.key === 'fra.1' || L.key === 'ger.1' ? n - 2 : n - 3;
    if (L.key !== 'usa.1' && rows[dropLine - 1] && rows[dropLine]) {
      const safe = rows[dropLine - 1], first = rows[dropLine];
      out.push({ sport: 'football', group: L.name, kind: 'race', title: `Survival line: ${safe.pts - first.pts} point${safe.pts - first.pts === 1 ? '' : 's'}`, value: `${safe.pts - first.pts}`, unit: `${safe.team.short} over ${first.team.short}`,
        detail: `${safe.team.name} sit just above the drop zone, ${safe.pts - first.pts} ahead of ${first.team.name}.` });
    }
  }
  return { insights: out, rates };
}

const fmtSigned = (n) => (n > 0 ? `+${n}` : `${n}`);
const fmtDay = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/Helsinki' });

// ---------- NHL ----------
const NHL = 'https://api-web.nhle.com/v1';

async function buildNhl() {
  const out = {};
  const season = nhlSeasonId();

  out.games = (await track('ESPN scores NHL', () => espnScoreboard('hockey/nhl', new Date(NOW.getTime() - 2 * DAY), new Date(NOW.getTime() + 2 * DAY), 'nhl'))) || [];
  out.games.sort((a, b) => new Date(a.t) - new Date(b.t));

  const st = await track('NHL standings', () => fetchJSON(`${NHL}/standings/now`));
  out.standings = (st?.standings || []).map(r => ({
    abbr: r.teamAbbrev?.default, name: r.teamName?.default, short: r.teamCommonName?.default || r.teamName?.default, logo: r.teamLogo,
    conf: r.conferenceName, div: r.divisionName, gp: r.gamesPlayed, w: r.wins, l: r.losses, otl: r.otLosses, pts: r.points,
    pct: r.pointPctg, gf: r.goalFor, ga: r.goalAgainst, gd: r.goalDifferential,
    l10: [r.l10Wins, r.l10Losses, r.l10OtLosses], streak: r.streakCode ? `${r.streakCode}${r.streakCount}` : '',
    home: [r.homeWins, r.homeLosses, r.homeOtLosses], road: [r.roadWins, r.roadLosses, r.roadOtLosses],
    rw: r.regulationWins, confSeq: r.conferenceSequence, divSeq: r.divisionSequence, wc: r.wildcardSequence, leagueSeq: r.leagueSequence,
  })).filter(r => r.abbr);

  // hot & cold from last 10
  const l10 = out.standings.map(r => ({ team: { name: r.name, short: r.short, abbr: r.abbr, logo: r.logo }, pts: 2 * (r.l10[0] || 0) + (r.l10[2] || 0), rec: `${r.l10[0]}-${r.l10[1]}-${r.l10[2]}`, streak: r.streak }));
  l10.sort((a, b) => b.pts - a.pts || streakVal(b.streak) - streakVal(a.streak));
  out.hot = l10.slice(0, 3);
  out.cold = l10.slice(-3).reverse();

  const lead = await track('NHL skater leaders', () => fetchJSON(`${NHL}/skater-stats-leaders/current?categories=points,goals,assists&limit=10`));
  const glead = await track('NHL goalie leaders', () => fetchJSON(`${NHL}/goalie-stats-leaders/current?categories=savePctg,goalsAgainstAverage,wins&limit=5`));
  const mapP = (p) => ({ name: `${p.firstName?.default ?? ''} ${p.lastName?.default ?? ''}`.trim(), team: p.teamAbbrev?.default ?? p.teamAbbrev, value: p.value, pos: p.position });
  out.leaders = {
    points: (lead?.points || []).map(mapP), goals: (lead?.goals || []).map(mapP), assists: (lead?.assists || []).map(mapP),
    savePctg: (glead?.savePctg || []).map(mapP), gaa: (glead?.goalsAgainstAverage || []).map(mapP), wins: (glead?.wins || []).map(mapP),
  };

  // Finnish players
  const sk = await track('NHL Finnish skaters', () => fetchJSON(`https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=false&sort=${encodeURIComponent('[{"property":"points","direction":"DESC"},{"property":"goals","direction":"DESC"}]')}&start=0&limit=60&cayenneExp=${encodeURIComponent(`gameTypeId=2 and nationalityCode="FIN" and seasonId<=${season} and seasonId>=${season}`)}`));
  const gk = await track('NHL Finnish goalies', () => fetchJSON(`https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=false&sort=${encodeURIComponent('[{"property":"wins","direction":"DESC"}]')}&start=0&limit=30&cayenneExp=${encodeURIComponent(`gameTypeId=2 and nationalityCode="FIN" and seasonId<=${season} and seasonId>=${season}`)}`));
  out.finns = {
    skaters: (sk?.data || []).map(p => ({ name: p.skaterFullName, team: p.teamAbbrevs, pos: p.positionCode, gp: p.gamesPlayed, g: p.goals, a: p.assists, p: p.points, pm: p.plusMinus })),
    goalies: (gk?.data || []).map(p => ({ name: p.goalieFullName, team: p.teamAbbrevs, gp: p.gamesPlayed, w: p.wins, sv: round(p.savePct, 3), gaa: round(p.goalsAgainstAverage, 2), so: p.shutouts })),
    src: 'stats',
  };
  // Varareitti: jos tilastopalvelu ei vastaa tai palauttaa tyhjää, kootaan lista joukkueiden rostereista (syntymämaa FIN) ja joukkuetilastoista.
  if (!out.finns.skaters.length || !out.finns.goalies.length) {
    const fb = await track('NHL Finnish players (from rosters)', () => finnsFromRosters(out.standings.map(r => r.abbr)));
    if (fb && !out.finns.skaters.length && fb.skaters.length) { out.finns.skaters = fb.skaters; out.finns.src = 'rosters'; }
    if (fb && !out.finns.goalies.length && fb.goalies.length) out.finns.goalies = fb.goalies;
  }
  return out;
}
async function finnsFromRosters(abbrs) {
  const sk = [], gk = [];
  let ok = 0;
  await pool(abbrs, 6, async (abbr) => {
    try {
      const { players } = await nhlRoster(fetchJSON, abbr, NOW);
      ok++;
      for (const p of players) {
        if (p.nat !== 'FIN' || !(p.gp > 0)) continue;
        if (p.g === 'G') gk.push({ name: p.name, team: abbr, gp: p.gp, w: p.wins ?? 0, sv: p.svp != null ? round(p.svp, 3) : null, gaa: p.gaa != null ? round(p.gaa, 2) : null, so: p.so ?? 0 });
        else sk.push({ name: p.name, team: abbr, pos: p.pos, gp: p.gp, g: p.goals ?? 0, a: p.ast ?? 0, p: p.pts ?? 0, pm: p.pm ?? 0 });
      }
    } catch { /* jatketaan */ }
  });
  if (!ok) throw new Error('no rosters');
  sk.sort((a, b) => b.p - a.p || b.g - a.g || a.gp - b.gp);
  gk.sort((a, b) => b.w - a.w || (b.sv ?? 0) - (a.sv ?? 0));
  return { skaters: sk, goalies: gk, src: 'rosters' };
}
const streakVal = (s) => { if (!s) return 0; const n = parseInt(s.slice(1)) || 0; return s[0] === 'W' ? n : -n; };

function nhlInsights(nhl) {
  const out = [];
  const S = nhl.standings || [];
  if (S.length < 10) return out;
  const G = 'NHL';
  const byPct = [...S].sort((a, b) => b.pct - a.pct);
  const pctRank = new Map(byPct.map((r, i) => [r.abbr, i + 1]));
  const byGd = [...S].sort((a, b) => (b.gd / Math.max(b.gp, 1)) - (a.gd / Math.max(a.gp, 1)));
  const gdRank = new Map(byGd.map((r, i) => [r.abbr, i + 1]));
  const diffs = S.map(r => ({ r, diff: gdRank.get(r.abbr) - pctRank.get(r.abbr) }));
  const over = [...diffs].sort((a, b) => b.diff - a.diff)[0];
  const under = [...diffs].sort((a, b) => a.diff - b.diff)[0];
  if (over?.diff >= 5) out.push({ sport: 'hockey', group: G, kind: 'luck', title: `${over.r.short} are living on borrowed time`, value: `${ord(pctRank.get(over.r.abbr))}`, unit: `in points %, ${ord(gdRank.get(over.r.abbr))} in goal diff`,
    detail: `${over.r.name} rank ${ord(pctRank.get(over.r.abbr))} in points percentage with a goal differential of ${fmtSigned(over.r.gd)} (${ord(gdRank.get(over.r.abbr))}). One-goal and overtime results are propping them up.` });
  if (under?.diff <= -5) out.push({ sport: 'hockey', group: G, kind: 'luck', title: `${under.r.short} are better than their record`, value: `${ord(pctRank.get(under.r.abbr))}`, unit: `in points %, ${ord(gdRank.get(under.r.abbr))} in goal diff`,
    detail: `${under.r.name} carry a ${fmtSigned(under.r.gd)} goal differential (${ord(gdRank.get(under.r.abbr))} in the league) but only rank ${ord(pctRank.get(under.r.abbr))} in points percentage. The underlying numbers say a run is coming.` });

  const top = byPct[0];
  if (top?.gp) out.push({ sport: 'hockey', group: G, kind: 'pace', title: `${top.short} on a ${Math.round(top.pts / top.gp * 82)}-point pace`, value: `${Math.round(top.pts / top.gp * 82)}`, unit: 'point pace over 82 games',
    detail: `${top.name} have ${top.pts} points from ${top.gp} games (${round(top.pct, 3)}). Only a handful of teams have cleared 120 in a season.` });

  // Playoff line per conference: 8th vs 9th
  for (const conf of [...new Set(S.map(r => r.conf))]) {
    const c = S.filter(r => r.conf === conf).sort((a, b) => a.confSeq - b.confSeq);
    if (c.length >= 9) {
      // last wild card in vs first team out; falls back to 8th/9th if wild card data is missing
      const in8 = c.find(r => r.wc === 2) || c[7], out9 = c.find(r => r.wc === 3) || c[8];
      out.push({ sport: 'hockey', group: G, kind: 'race', title: `${conf}: ${in8.pts - out9.pts} point${in8.pts - out9.pts === 1 ? '' : 's'} at the playoff line`, value: `${in8.pts - out9.pts}`, unit: `${in8.short} over ${out9.short}`,
        detail: `${in8.name} hold the last playoff spot in the ${conf} with ${in8.pts} points. ${out9.name} are first out with ${out9.pts}${out9.gp !== in8.gp ? ` (${out9.gp - in8.gp > 0 ? `${out9.gp - in8.gp} more` : `${in8.gp - out9.gp} fewer`} games played)` : ''}.` });
    }
  }

  // Home/road split
  const split = S.map(r => {
    const hg = (r.home[0] + r.home[1] + r.home[2]) || 1, rg = (r.road[0] + r.road[1] + r.road[2]) || 1;
    return { r, hp: (2 * r.home[0] + r.home[2]) / (2 * hg), rp: (2 * r.road[0] + r.road[2]) / (2 * rg) };
  }).filter(x => Number.isFinite(x.hp)).sort((a, b) => (b.hp - b.rp) - (a.hp - a.rp));
  if (split[0] && split[0].hp - split[0].rp > 0.2) {
    const x = split[0];
    out.push({ sport: 'hockey', group: G, kind: 'split', title: `${x.r.short} are a different team at home`, value: `${x.r.home.join('-')}`, unit: `at home, ${x.r.road.join('-')} on the road`,
      detail: `${x.r.name} have won ${Math.round(x.hp * 100)}% of available points at home and ${Math.round(x.rp * 100)}% away.` });
  }

  // Streaks
  const hotS = [...S].sort((a, b) => streakVal(b.streak) - streakVal(a.streak));
  if (streakVal(hotS[0]?.streak) >= 4) out.push({ sport: 'hockey', group: G, kind: 'streak', title: `${hotS[0].short} have won ${streakVal(hotS[0].streak)} straight`, value: hotS[0].streak, unit: 'current streak',
    detail: `${hotS[0].name} are the hottest team in the league right now, ${hotS[0].l10.join('-')} over their last 10.` });
  const coldS = hotS[hotS.length - 1];
  if (coldS && streakVal(coldS.streak) <= -4) out.push({ sport: 'hockey', group: G, kind: 'streak', title: `${coldS.short} have lost ${-streakVal(coldS.streak)} in a row`, value: coldS.streak, unit: 'current streak',
    detail: `${coldS.name} are ${coldS.l10.join('-')} over their last 10 games.` });

  // League scoring
  const gf = S.reduce((s, r) => s + (r.gf || 0), 0), gp = S.reduce((s, r) => s + (r.gp || 0), 0);
  if (gp) {
    const att = [...S].sort((a, b) => b.gf / b.gp - a.gf / a.gp)[0];
    const def = [...S].sort((a, b) => a.ga / a.gp - b.ga / b.gp)[0];
    out.push({ sport: 'hockey', group: G, kind: 'rate', title: `League scoring: ${round(gf / (gp / 2), 2)} goals a game`, value: `${round(gf / (gp / 2), 2)}`, unit: 'goals per game, both teams',
      detail: `Best attack: ${att.short} (${round(att.gf / att.gp, 2)} per game). Stingiest defence: ${def.short} (${round(def.ga / def.gp, 2)} against).` });
  }

  // Finns
  const f = nhl.finns?.skaters || [];
  if (f.length) {
    const scorers = f.filter(p => p.p > 0).length;
    const g = [...f].sort((a, b) => b.g - a.g)[0];
    out.push({ sport: 'hockey', group: 'Finns in the NHL', kind: 'finn', title: `${f[0].name} leads the Finns`, value: `${f[0].p}`, unit: `points (${f[0].g}+${f[0].a}) for ${f[0].team}`,
      detail: `${f.length} Finnish skaters have played this season and ${scorers} of them are on the scoresheet. Top goal scorer: ${g.name} with ${g.g}.` });
  }
  const fg = (nhl.finns?.goalies || []).filter(g => g.gp >= 5).sort((a, b) => b.sv - a.sv)[0];
  if (fg) out.push({ sport: 'hockey', group: 'Finns in the NHL', kind: 'finn', title: `${fg.name} is the sharpest Finnish goalie`, value: `${(fg.sv ?? 0).toFixed(3).replace(/^0/, '')}`, unit: `save % in ${fg.gp} games`,
    detail: `${fg.name} (${fg.team}) has ${fg.w} wins, a ${fg.gaa} GAA and ${fg.so} shutout${fg.so === 1 ? '' : 's'}.` });
  return out;
}

// ---------- Liiga ----------
const LIIGA_NAMES = { tappara: 'Tappara', hifk: 'HIFK', ifk: 'HIFK', tps: 'TPS', hpk: 'HPK', jyp: 'JYP', kalpa: 'KalPa', karpat: 'Kärpät', 'kärpät': 'Kärpät', lukko: 'Lukko', pelicans: 'Pelicans', saipa: 'SaiPa', assat: 'Ässät', 'ässät': 'Ässät', ilves: 'Ilves', jukurit: 'Jukurit', sport: 'Sport', kookoo: 'KooKoo', 'k-espoo': 'K-Espoo', kiekkoespoo: 'K-Espoo', 'kiekko-espoo': 'K-Espoo', jokerit: 'Jokerit' };
function liigaName(t) {
  const raw = t?.teamName || t?.name || String(t?.teamId || '').split(':').pop() || '?';
  if (/[A-ZÄÖ]/.test(raw)) return raw;
  return LIIGA_NAMES[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1);
}

async function buildLiiga() {
  const y = NOW.getUTCFullYear(), m = NOW.getUTCMonth() + 1;
  const seasonGuess = m >= 7 ? y + 1 : y;
  let raw = null, usedSeason = null;
  for (const s of [seasonGuess, seasonGuess - 1]) {
    raw = await track(`Liiga games ${s}`, () => fetchJSON(`https://liiga.fi/api/v2/games?tournament=runkosarja&season=${s}`));
    const arr = Array.isArray(raw) ? raw : raw?.games || raw?.data || [];
    if (arr.length) { raw = arr; usedSeason = s; break; }
    raw = null;
  }
  if (!raw) return null;

  const games = raw.map(g => {
    const ft = String(g.finishedType || '');
    const ended = g.ended === true || /ENDED/i.test(ft);
    const started = g.started === true;
    const note = /WINNING_SHOT|SHOOTOUT|PENALTY_SHOT/i.test(ft) ? 'SO' : /EXTENDED|OVERTIME/i.test(ft) ? 'OT' : '';
    return {
      id: `L${g.id}`, lg: 'liiga', t: g.start, s: ended ? 'post' : started ? 'in' : 'pre', done: ended,
      d: ended ? `Final${note ? ` ${note}` : ''}` : started ? 'Live' : '', note,
      home: { name: liigaName(g.homeTeam), short: liigaName(g.homeTeam), score: num(g.homeTeam?.goals) },
      away: { name: liigaName(g.awayTeam), short: liigaName(g.awayTeam), score: num(g.awayTeam?.goals) },
    };
  }).filter(g => g.t).sort((a, b) => new Date(a.t) - new Date(b.t));

  // standings: 3 reg win, 2 OT/SO win, 1 OT/SO loss
  const T = new Map();
  const get = (n) => { if (!T.has(n)) T.set(n, { team: { name: n, short: n }, gp: 0, w: 0, otw: 0, otl: 0, l: 0, gf: 0, ga: 0, pts: 0, hw: 0, hg: 0, aw: 0, ag: 0, res: [] }); return T.get(n); };
  for (const g of games.filter(x => x.done && x.home.score != null && x.away.score != null)) {
    const h = get(g.home.name), a = get(g.away.name);
    const homeWon = g.home.score > g.away.score;
    const extra = !!g.note;
    const W = homeWon ? h : a, L = homeWon ? a : h;
    [h, a].forEach(x => x.gp++);
    h.gf += g.home.score; h.ga += g.away.score; a.gf += g.away.score; a.ga += g.home.score;
    h.hg++; a.ag++;
    if (homeWon) h.hw++; else a.aw++;
    if (extra) { W.otw++; W.pts += 2; L.otl++; L.pts += 1; } else { W.w++; W.pts += 3; L.l++; }
    W.res.push({ r: extra ? 'OTW' : 'W', gf: W === h ? g.home.score : g.away.score, ga: W === h ? g.away.score : g.home.score, t: g.t });
    L.res.push({ r: extra ? 'OTL' : 'L', gf: L === h ? g.home.score : g.away.score, ga: L === h ? g.away.score : g.home.score, t: g.t });
  }
  const table = [...T.values()].map(t => ({ ...t, gd: t.gf - t.ga })).sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf);
  table.forEach((r, i) => { r.rank = i + 1; r.form = r.res.slice(-5).map(x => x.r).join(','); });

  const P = { W: 3, OTW: 2, OTL: 1, L: 0 };
  const hc = table.filter(t => t.res.length >= 5).map(t => {
    const last = t.res.slice(-6);
    return { team: t.team, form: last.map(x => x.r === 'OTW' ? 'W' : x.r === 'OTL' ? 'O' : x.r).join(''), pts: last.reduce((s, x) => s + P[x.r], 0), max: last.length * 3, gd: last.reduce((s, x) => s + x.gf - x.ga, 0) };
  }).sort((a, b) => b.pts / b.max - a.pts / a.max || b.gd - a.gd);

  const showFrom = NOW.getTime() - 8 * DAY, showTo = NOW.getTime() + 10 * DAY;
  return {
    games: games.filter(g => { const t = new Date(g.t).getTime(); return t >= showFrom && t <= showTo; }),
    season: usedSeason,
    standings: table.map(({ res, ...r }) => r),
    hot: hc.slice(0, 3), cold: hc.slice(-3).reverse(),
    _all: games, _table: table,
  };
}

function liigaInsights(L) {
  const out = [];
  if (!L?._table?.length) return out;
  const T = L._table, G = 'Liiga';
  const byGd = [...T].sort((a, b) => b.gd / Math.max(b.gp, 1) - a.gd / Math.max(a.gp, 1));
  const gdRank = new Map(byGd.map((r, i) => [r.team.name, i + 1]));
  const diffs = T.map(r => ({ r, diff: gdRank.get(r.team.name) - r.rank }));
  const over = [...diffs].sort((a, b) => b.diff - a.diff)[0];
  const under = [...diffs].sort((a, b) => a.diff - b.diff)[0];
  if (over?.diff >= 3) out.push({ sport: 'hockey', group: G, kind: 'luck', title: `${over.r.team.name} are winning ugly`, value: `${ord(over.r.rank)}`, unit: `but ${ord(gdRank.get(over.r.team.name))} in goal difference`,
    detail: `${over.r.team.name} sit ${ord(over.r.rank)} with a ${fmtSigned(over.r.gd)} goal difference. ${over.r.otw} wins have come in overtime or shootouts.` });
  if (under?.diff <= -3) out.push({ sport: 'hockey', group: G, kind: 'luck', title: `${under.r.team.name} are better than their spot`, value: `${ord(under.r.rank)}`, unit: `but ${ord(gdRank.get(under.r.team.name))} in goal difference`,
    detail: `${under.r.team.name} have a ${fmtSigned(under.r.gd)} goal difference, ${ord(gdRank.get(under.r.team.name))} best in the league, but sit ${ord(under.r.rank)}.` });
  const top = T[0];
  if (top?.gp) out.push({ sport: 'hockey', group: G, kind: 'pace', title: `${top.team.name} on a ${Math.round(top.pts / top.gp * LIIGA_GAMES)}-point pace`, value: `${Math.round(top.pts / top.gp * LIIGA_GAMES)}`, unit: `point pace over ${LIIGA_GAMES} games`,
    detail: `${top.team.name} lead with ${top.pts} points from ${top.gp} games${T[1] ? `, ${top.pts - T[1].pts} ahead of ${T[1].team.name}` : ''}.` });
  const done = L._all.filter(g => g.done);
  if (done.length > 20) {
    const ot = done.filter(g => g.note).length;
    const hw = done.filter(g => g.home.score > g.away.score).length;
    out.push({ sport: 'hockey', group: G, kind: 'rate', title: `${Math.round(ot / done.length * 100)}% of games go past 60 minutes`, value: `${Math.round(ot / done.length * 100)}%`, unit: 'to overtime or shootout',
      detail: `${ot} of ${done.length} Liiga games this season have needed overtime or a shootout. Home teams have won ${Math.round(hw / done.length * 100)}%.` });
    const gpg = round(done.reduce((s, g) => s + g.home.score + g.away.score, 0) / done.length, 2);
    const att = [...T].sort((a, b) => b.gf / b.gp - a.gf / a.gp)[0], def = [...T].sort((a, b) => a.ga / a.gp - b.ga / b.gp)[0];
    out.push({ sport: 'hockey', group: G, kind: 'rate', title: `${gpg} goals a game in Liiga`, value: `${gpg}`, unit: 'goals per game, both teams',
      detail: `Best attack: ${att.team.name} (${round(att.gf / att.gp, 2)} per game). Tightest defence: ${def.team.name} (${round(def.ga / def.gp, 2)} against).` });
  }
  // streaks
  const st = T.map(t => { let w = 0; for (let i = t.res.length - 1; i >= 0 && /W/.test(t.res[i].r); i--) w++; let l = 0; for (let i = t.res.length - 1; i >= 0 && /L/.test(t.res[i].r); i--) l++; return { t, w, l }; });
  const bw = [...st].sort((a, b) => b.w - a.w)[0];
  if (bw?.w >= 4) out.push({ sport: 'hockey', group: G, kind: 'streak', title: `${bw.t.team.name} have won ${bw.w} straight`, value: `W${bw.w}`, unit: 'current streak', detail: `${bw.t.team.name} have won ${bw.w} straight.` });
  const bl = [...st].sort((a, b) => b.l - a.l)[0];
  if (bl?.l >= 4) out.push({ sport: 'hockey', group: G, kind: 'streak', title: `${bl.t.team.name} have lost ${bl.l} in a row`, value: `L${bl.l}`, unit: 'current streak', detail: `${bl.t.team.name} have lost ${bl.l} in a row.` });
  return out;
}

// ---------- favourites ----------
async function buildFavorites(nhl, leagues) {
  const out = [];
  for (const F of FAVORITES) {
    const fav = { key: F.key, name: F.name, short: F.short, sport: F.sport, color: F.color, accent: F.accent, ids: [F.espnId, F.nhlAbbrev].filter(Boolean), last: null, next: null, form: '', pos: null };
    try {
      if (F.sport === 'hockey') {
        const sched = await track(`NHL schedule ${F.nhlAbbrev}`, () => fetchJSON(`${NHL}/club-schedule-season/${F.nhlAbbrev}/now`));
        const gs = (sched?.games || []).map(g => {
          const fin = /FINAL|OFF/.test(g.gameState), live = /LIVE|CRIT/.test(g.gameState);
          const lp = g.gameOutcome?.lastPeriodType;
          const side = (t) => ({ name: `${t.placeName?.default ?? ''} ${t.commonName?.default ?? ''}`.trim() || t.abbrev, short: t.commonName?.default || t.abbrev, abbr: t.abbrev, logo: t.logo || t.darkLogo, score: num(t.score) });
          return { id: String(g.id), lg: 'nhl', t: g.startTimeUTC, s: fin ? 'post' : live ? 'in' : 'pre', done: fin, d: fin ? `Final${lp && lp !== 'REG' ? `/${lp}` : ''}` : live ? 'Live' : '', note: lp && lp !== 'REG' ? lp : '', home: side(g.homeTeam), away: side(g.awayTeam), gameType: g.gameType };
        }).filter(g => g.gameType === 2 || g.gameType === 3 || g.gameType == null);
        const past = gs.filter(g => g.done), fut = gs.filter(g => !g.done);
        fav.last = past[past.length - 1] || null;
        fav.next = fut[0] || null;
        fav.form = past.slice(-5).map(g => { const me = g.home.abbr === F.nhlAbbrev ? g.home : g.away, op = me === g.home ? g.away : g.home; return me.score > op.score ? 'W' : g.note ? 'O' : 'L'; }).join('');
        const row = (nhl.standings || []).find(r => r.abbr === F.nhlAbbrev);
        if (row) {
          const confRows = nhl.standings.filter(r => r.conf === row.conf).sort((a, b) => a.confSeq - b.confSeq);
          const inPo = (r) => r.divSeq <= 3 || (r.wc >= 1 && r.wc <= 2);
          const cut = confRows.find(r => r.wc === 2) || confRows[7];
          fav.pos = { text: `${ord(row.divSeq)} in ${row.div}, ${ord(row.confSeq)} in the ${row.conf}`, pts: row.pts, gp: row.gp, record: `${row.w}-${row.l}-${row.otl}`,
            extra: inPo(row) ? 'In a playoff spot' : cut ? `${cut.pts - row.pts} pts back of a playoff spot` : '' };
        }
        const cs = await track(`NHL club stats ${F.nhlAbbrev}`, () => fetchJSON(`${NHL}/club-stats/${F.nhlAbbrev}/now`));
        fav.scorers = (cs?.skaters || []).sort((a, b) => b.points - a.points).slice(0, 5).map(p => ({ name: `${p.firstName?.default ?? ''} ${p.lastName?.default ?? ''}`.trim(), g: p.goals, a: p.assists, p: p.points, gp: p.gamesPlayed }));
      } else {
        const fg = [];
        for (const L of Object.values(leagues)) for (const g of L._all || []) if (g.home.id === F.espnId || g.away.id === F.espnId) fg.push({ ...g, comp: L.short });
        const extra = await track(`ESPN schedule ${F.short}`, () => espnTeamSchedule(`soccer/${F.league}`, F.espnId));
        const lgShort = (slug) => FOOTBALL_LEAGUES.find(l => l.key === slug)?.short || '';
        for (const g of extra || []) if (!fg.some(p => p.id === g.id)) fg.push({ ...g, comp: lgShort(g.lg) });
        fg.sort((a, b) => new Date(a.t) - new Date(b.t));
        const past = fg.filter(g => g.done), fut = fg.filter(g => !g.done && g.s !== 'off' && new Date(g.t) > new Date(NOW.getTime() - 3 * 3600000));
        fav.last = past[past.length - 1] || null;
        fav.next = fut[0] || null;
        fav.form = past.slice(-5).map(g => { const me = g.home.id === F.espnId ? g.home : g.away, op = me === g.home ? g.away : g.home; return me.score > op.score ? 'W' : me.score < op.score ? 'L' : 'D'; }).join('');
        const lg = leagues[F.league];
        for (const grp of lg?.standings || []) {
          const row = grp.rows.find(r => r.team.id === F.espnId);
          if (row) {
            const lead = grp.rows[0];
            fav.pos = { text: `${ord(row.rank)} in ${lg.name}${lg.standings.length > 1 && grp.name ? ` (${grp.name})` : ''}`, pts: row.pts, gp: row.gp, record: `${row.w}-${row.d}-${row.l}`, gd: row.gd,
              extra: row.rank === 1 ? `Top of the table` : `${lead.pts - row.pts} pts off the top` };
          }
        }
      }
    } catch (e) { console.warn('favorite', F.key, e.message); }
    out.push(fav);
  }
  return out;
}

// ---------- news ----------
const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, '’').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const stripTags = (s) => decode(decode(s).replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function tagVal(block, name) {
  const re = new RegExp(`<${name.replace(':', '\\:')}(?:\\s[^>]*)?>([\\s\\S]*?)</${name.replace(':', '\\:')}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}
function parseFeed(xml, src) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map(b => {
    const title = stripTags(tagVal(b, 'title'));
    let url = stripTags(tagVal(b, 'link'));
    if (!/^https?:/.test(url)) { const m = b.match(/<link[^>]*href="([^"]+)"/i); url = m ? decode(m[1]) : ''; }
    if (!/^https?:/.test(url)) { const g = stripTags(tagVal(b, 'guid')); if (/^https?:/.test(g)) url = g; }
    const date = stripTags(tagVal(b, 'pubDate') || tagVal(b, 'published') || tagVal(b, 'updated') || tagVal(b, 'dc:date'));
    const desc = stripTags(tagVal(b, 'description') || tagVal(b, 'summary')).slice(0, 220);
    const img = (b.match(/<media:(?:content|thumbnail)[^>]*url="([^"]+)"/i) || b.match(/<enclosure[^>]*url="([^"]+)"/i) || [])[1];
    const t = date ? new Date(date) : null;
    return { title, url, t: t && !isNaN(t) ? t.toISOString() : null, desc, img: img ? decode(img) : null, src: src.name, lang: src.lang, sport: src.sport };
  }).filter(x => x.title && x.url);
}

const kwRe = (list) => new RegExp(`(?<![a-zåäö])(${list.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i');
const HOCKEY_RE = kwRe(KEYWORDS.hockey), FOOTBALL_RE = kwRe(KEYWORDS.football);
function classify(item) {
  if (item.sport !== 'mixed') return item.sport;
  const txt = `${item.title} ${item.desc}`;
  const f = FOOTBALL_RE.test(txt), h = HOCKEY_RE.test(txt);
  if (f && !h) return 'football';
  if (h && !f) return 'hockey';
  if (h && f) return /jääkiekko|nhl|liiga\b|leijonat/i.test(item.title) ? 'hockey' : 'football';
  return null;
}

const STOP = new Set('the and for with from that this after over into their have will been what when where they says said about more than just his her its are was were has not but out new how why who off all can one two three four five six win wins beat beats goal goals game games match season league club team coach player players report live update updates news first last week year years ja on ei että kun se hän ovat oli myös mutta tai jo nyt vielä sen hänen kanssa jälkeen ennen kauden ottelu ottelun'.split(' '));
const tokens = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9åäöéü\s]/gi, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)));

async function buildNews() {
  const all = [];
  await pool(FEEDS, 6, async (src) => {
    const items = await track(`News ${src.name} ${src.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48)}`, async () => parseFeed(await fetchRaw(src.url, { accept: 'application/rss+xml, application/xml, text/xml, */*' }), src));
    for (const it of items || []) { const s = classify(it); if (s) all.push({ ...it, sport: s }); }
  });
  await pool(ESPN_NEWS, 4, async (src) => {
    const j = await track(`News ESPN ${src.path}`, () => fetchJSON(`${ESPN}/${src.path}/news?limit=30`));
    for (const a of j?.articles || []) {
      const url = a.links?.web?.href;
      if (a.headline && url) all.push({ title: a.headline, url, t: a.published || a.lastModified || null, desc: (a.description || '').slice(0, 220), img: a.images?.[0]?.url || null, src: 'ESPN', lang: 'en', sport: src.sport });
    }
  });

  const cutoff = NOW.getTime() - 4 * DAY;
  const seen = new Map();
  let items = all.filter(x => !x.t || new Date(x.t).getTime() >= cutoff).filter(x => {
    const k = x.title.toLowerCase().replace(/[^a-z0-9åäö]/g, '').slice(0, 80);
    const u = x.url.split('?')[0];
    const prev = seen.get(k) || seen.get(u);
    if (prev) { if (prev.src !== x.src) prev._also.add(x.src); return false; }
    x._also = new Set();
    seen.set(k, x); seen.set(u, x); return true;
  });

  // favourites + buzz (how many different outlets cover the same story)
  for (const it of items) {
    const txt = `${it.title} ${it.desc}`;
    it.fav = FAVORITES.filter(F => F.sport === it.sport && F.match.test(txt)).map(F => F.key);
    it._tok = tokens(it.title);
  }
  for (const a of items) {
    const srcs = new Set();
    for (const b of items) {
      if (a === b || a.src === b.src || a.lang !== b.lang || a.sport !== b.sport) continue;
      if (a.t && b.t && Math.abs(new Date(a.t) - new Date(b.t)) > 1.5 * DAY) continue;
      let inter = 0; for (const w of a._tok) if (b._tok.has(w)) inter++;
      const uni = a._tok.size + b._tok.size - inter;
      if (inter >= 2 && uni && inter / uni >= 0.25) srcs.add(b.src);
    }
    for (const x of a._also) srcs.add(x);
    a.buzz = srcs.size;
  }
  items.forEach(i => { delete i._tok; delete i._also; });
  items.sort((a, b) => new Date(b.t || 0) - new Date(a.t || 0));
  items = items.slice(0, 320);
  return items;
}

// ---------- main ----------
async function main() {
  console.log('Building data at', NOW.toISOString());
  SCHED = await track('Daily scores (ESPN)', () => fetchSchedule({ fetchJSON, now: NOW, leagues: FOOTBALL_LEAGUES, normEspnEvent }));
  if (SCHED) console.log(`Daily scores: ${SCHED.fetched} day requests, ${SCHED.failed} failed`);
  const [leagues, nhl, liiga, news] = await Promise.all([
    buildFootball(), buildNhl(), track('Liiga', buildLiiga), buildNews(),
  ]);

  const favorites = await buildFavorites(nhl, leagues);
  const fb = footballInsights(leagues);
  const insights = [...nhlInsights(nhl), ...liigaInsights(liiga), ...fb.insights];

  // strip internals
  const cleanLeagues = {};
  for (const [k, L] of Object.entries(leagues)) { const { _all, _teams, ...rest } = L; cleanLeagues[k] = rest; }
  const cleanLiiga = liiga ? (({ _all, _table, ...rest }) => rest)(liiga) : null;

  const data = {
    generatedAt: NOW.toISOString(),
    favorites,
    hockey: { nhl, liiga: cleanLiiga },
    football: { order: FOOTBALL_LEAGUES.map(l => l.key), leagues: cleanLeagues, rates: fb.rates },
    news,
    insights,
    status,
  };
  await writeFile(OUT, JSON.stringify(data));
  const ok = status.filter(s => s.ok).length;
  console.log(`Done: ${ok}/${status.length} sources ok, ${news.length} news items, ${insights.length} insights. Wrote ${OUT} (${Math.round(JSON.stringify(data).length / 1024)} kB)`);
  for (const s of status.filter(s => !s.ok)) console.log(`  failed: ${s.name} (${s.error})`);

  // päivänvalitsin ja joukkuesivut: _site/days/*.json, _site/teams/*.json
  if (SCHED) {
    try {
      const r = await writeSchedule(SCHED, { outDir: process.env.SITE_DIR || '_site', now: NOW, liigaAll: liiga?._all });
      console.log(`Schedule: ${r.days} days, ${r.teams} teams, ${r.games} games`);
    } catch (e) { console.log('Schedule files failed:', e.message); }
  }

  // klikattavat ottelunäkymät: _site/games/*.json
  try {
    const extraGames = SCHED ? Object.values(SCHED.src).flatMap(x => Object.values(x).flat()) : [];
    const r = await buildGameDetails({ data, outDir: process.env.SITE_DIR || '_site', fetchJSON, now: NOW, extraGames });
    console.log(`Game details: ${r.built} built, ${r.reused} reused from the live site, ${r.failed} failed (${r.total} games)`);
  } catch (e) { console.log('Game details failed:', e.message); }

  // rosterit, pörssit, pudotuspelit, haku ja maali-ilmoitukset
  try { console.log(`Extras: ${await buildExtras({ data, outDir: process.env.SITE_DIR || '_site', fetchJSON, now: NOW, schedGames: SCHED ? Object.values(SCHED.src).flatMap(x => Object.values(x).flat()) : [], liigaAll: liiga?._all || [] })}`); }
  catch (e) { console.log('Extras failed:', e.message); }
}

main().catch(e => { console.error(e); process.exit(1); });
