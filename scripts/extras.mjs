// Rink & Pitch – rosterit, pelaajat, pörssit, loukkaantumiset, pudotuspelit, haku ja maali-ilmoitukset.
// rosters/<joukkue>.json  pelaajat kauden tilastoineen (NHL:ssä myös viimeiset ottelut) ja poissaolot
// leaders.json            pistepörssit ja tilastojohtajat sarjoittain
// playoffs.json           NHL:n ja Liigan pudotuspelikaaviot (vain keväällä, kun niitä pelataan) sekä
//                         'jos pudotuspelit alkaisivat tänään' -asetelmat, todennäköisyydet ja NHL:n draft-lotto
// search.json             joukkueet ja pelaajat hakua varten
// draft.json              NHL:n Central Scoutingin ranking ja suosikkijoukkueen prospektit tilastoineen
// moves.json              NHL-joukkueiden siirrot, nostot ja sopimukset (ESPN)
// proj-cache.json         NHL:n jäljellä oleva otteluohjelma (päivitetään 12 tunnin välein)
// Rosterit päivitetään 12 tunnin välein; välissä ne luetaan julkaistulta sivustolta (rosters/bundle.json).

import { writeFile, mkdir } from 'node:fs/promises';
import { slug, teamKey } from './schedule-days.mjs';
import { buildWeekly } from './weekly.mjs';
import { buildKits } from './kits.mjs';
import { nhlProjection, liigaProjection, footballProjection } from './projections.mjs';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const NHLW = 'https://api-web.nhle.com/v1';
const LIIGA = 'https://liiga.fi/api/v2';
const HOUR = 3600000;

const num = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') return num(v.value ?? v.displayValue); const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const txt = (v) => (v == null ? '' : typeof v === 'object' ? (v.default ?? '') : String(v));
const age = (dob, now) => { if (!dob) return null; const d = new Date(dob); if (isNaN(d)) return null; let a = now.getUTCFullYear() - d.getUTCFullYear(); const m = now.getUTCMonth() - d.getUTCMonth(); if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) a--; return a; };
function siteBase() {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const [owner, repo] = String(process.env.GITHUB_REPOSITORY || '').split('/');
  if (!owner || !repo) return null;
  const host = `${owner.toLowerCase()}.github.io`;
  return repo.toLowerCase() === host ? `https://${host}` : `https://${host}/${repo}`;
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } })); }
const FB_GROUP = (pos) => { const p = String(pos || '').toUpperCase(); if (/^G/.test(p)) return 'GK'; if (/^D|B$|CB|CD|WB|LB|RB/.test(p)) return 'DF'; if (/^F|ST|CF|W$|LW|RW/.test(p)) return 'FW'; return 'MF'; };

// ---------- jalkapallo ----------
async function footballRoster(fetchJSON, lg, team, labAgg, now) {
  const j = await fetchJSON(`${ESPN}/soccer/${lg}/teams/${team.id}/roster`);
  const list = j.athletes || (j.positions || []).flatMap(p => p.athletes || []) || [];
  const players = list.map(a => {
    const st = {};
    for (const c of a.statistics?.splits?.categories || []) for (const s of c.stats || []) st[s.name] = num(s.value ?? s.displayValue);
    const lab = labAgg?.get(String(a.id));
    const inj = (a.injuries || [])[0];
    return {
      id: String(a.id), name: a.displayName || a.fullName, no: a.jersey || '', pos: a.position?.abbreviation || a.position?.name || '', g: FB_GROUP(a.position?.abbreviation || a.position?.name),
      age: a.age ?? age(a.dateOfBirth, now), nat: a.citizenship || a.flag?.alt || a.birthPlace?.country || '',
      gp: st.appearances ?? lab?.gp ?? null, st: st.starts ?? lab?.starts ?? null, min: lab?.min ?? st.minutes ?? null,
      goals: st.totalGoals ?? lab?.goals ?? null, ast: st.goalAssists ?? lab?.ast ?? null, shots: st.totalShots ?? lab?.shots ?? null,
      yc: st.yellowCards ?? null, rc: st.redCards ?? null, sv: st.saves ?? null, ga: st.goalsConceded ?? null,
      inj: inj ? { s: inj.status || inj.type?.description || 'Out', d: inj.details?.detail || inj.details?.type || inj.shortComment || '', ret: inj.details?.returnDate || null } : null,
    };
  }).filter(p => p.name);
  return { players };
}
function labAggregate(cache) {
  // lab/cache.json: m[id].p = [[athleteId, side, group, starter, mins, goals, ast, shots, sot], ...]
  const agg = new Map();
  for (const m of Object.values(cache?.m || {})) for (const r of m.p || []) {
    const id = String(r[0]); const a = agg.get(id) || { gp: 0, starts: 0, min: 0, goals: 0, ast: 0, shots: 0 };
    a.gp++; a.starts += r[3]; a.min += r[4]; a.goals += r[5]; a.ast += r[6]; a.shots += r[7]; agg.set(id, a);
  }
  return agg;
}

// ---------- NHL ----------
export async function nhlRoster(fetchJSON, abbr, now) {
  const [ro, cs] = await Promise.all([fetchJSON(`${NHLW}/roster/${abbr}/current`), fetchJSON(`${NHLW}/club-stats/${abbr}/now`).catch(() => null)]);
  const sk = new Map((cs?.skaters || []).map(s => [s.playerId, s])), gk = new Map((cs?.goalies || []).map(s => [s.playerId, s]));
  const map = (p, grp) => {
    const s = grp === 'G' ? gk.get(p.id) : sk.get(p.id);
    const toi = s?.avgTimeOnIcePerGame != null ? num(s.avgTimeOnIcePerGame) : null;
    return {
      id: String(p.id), name: `${txt(p.firstName)} ${txt(p.lastName)}`.trim(), no: p.sweaterNumber ?? '', pos: p.positionCode || grp, g: grp,
      age: age(p.birthDate, now), nat: p.birthCountry || '', shoots: p.shootsCatches || '', h: p.heightInCentimeters || null, w: p.weightInKilograms || null, photo: p.headshot || null,
      gp: s?.gamesPlayed ?? 0, goals: s?.goals ?? null, ast: s?.assists ?? null, pts: s?.points ?? null, pm: s?.plusMinus ?? null, pim: s?.penaltyMinutes ?? null, shots: s?.shots ?? null,
      toi: toi != null ? (toi > 100 ? Math.round(toi / 6) / 10 : toi) : null,
      svp: grp === 'G' ? num(s?.savePercentage) : null, gaa: grp === 'G' ? num(s?.goalsAgainstAverage) : null, wins: grp === 'G' ? s?.wins ?? null : null, so: grp === 'G' ? s?.shutouts ?? null : null,
    };
  };
  return { players: [...(ro.forwards || []).map(p => map(p, 'F')), ...(ro.defensemen || []).map(p => map(p, 'D')), ...(ro.goalies || []).map(p => map(p, 'G'))] };
}
async function nhlGameLog(fetchJSON, id) {
  const j = await fetchJSON(`${NHLW}/player/${id}/game-log/now`);
  return (j.gameLog || []).slice(0, 10).map(g => ({ d: g.gameDate, opp: g.opponentAbbrev, h: g.homeRoadFlag === 'H', gid: g.gameId, g: g.goals ?? null, a: g.assists ?? null, p: g.points ?? null, pm: g.plusMinus ?? null, s: g.shots ?? null, toi: g.toi || null, sa: g.shotsAgainst ?? null, ga: g.goalsAgainst ?? null, svp: num(g.savePctg), dec: g.decision || null }));
}

// ---------- Liiga ----------
async function liigaPlayers(fetchJSON, season) {
  const arr = (j) => (Array.isArray(j) ? j : j?.players || j?.data || []);
  const [sk, gk] = await Promise.all([
    fetchJSON(`${LIIGA}/players/stats/summed/${season}/${season}/runkosarja/true?dataType=basicStats`).then(arr),
    fetchJSON(`${LIIGA}/players/stats/summed/${season}/${season}/runkosarja/true?dataType=basicStatsGk`).then(arr).catch(() => []),
  ]);
  const gkBy = new Map(gk.map(r => [r.playerId, r]));
  const byTeam = new Map();
  for (const r of sk) {
    if (r.current === false) continue;
    const isG = r.goalkeeper || /GOAL|MAALI/i.test(r.role || '');
    const g = isG ? gkBy.get(r.playerId) || r : null;
    const role = String(r.role || '').toUpperCase();
    const toiAvg = num(r.timeOnIceAvg);
    const p = {
      id: String(r.playerId), name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), no: r.jersey ?? '', pos: isG ? 'G' : /DEF|PUOL/.test(role) ? 'D' : /CENT|KESK/.test(role) ? 'C' : /LEFT|VAS/.test(role) ? 'LW' : /RIGHT|OIK/.test(role) ? 'RW' : 'F', g: isG ? 'G' : /DEF|PUOL/.test(role) ? 'D' : 'F',
      nat: r.nationality || '', gp: r.playedGames ?? r.games ?? 0, goals: isG ? null : r.goals, ast: isG ? null : r.assists, pts: isG ? null : r.points, pm: isG ? null : r.plusMinus, pim: r.penaltyMinutes ?? null, shots: isG ? null : r.shots,
      toi: toiAvg != null ? (toiAvg > 100 ? Math.round(toiAvg / 6) / 10 : toiAvg) : null, xg: isG ? null : num(r.expectedGoals),
      svp: g ? (num(g.savePercentage) > 1 ? num(g.savePercentage) / 100 : num(g.savePercentage)) : null, gaa: g ? num(g.goalsAgainstAverage) : null,
      inj: r.injured ? { s: 'Injured', d: '' } : r.suspended ? { s: 'Suspended', d: '' } : null,
    };
    const tk = `l_${slug(r.teamName)}`;
    if (!byTeam.has(tk)) byTeam.set(tk, []);
    byTeam.get(tk).push(p);
  }
  return byTeam;
}

// ---------- pudotuspelit ----------
async function nhlBracket(fetchJSON, now) {
  const y = now.getUTCMonth() + 1 >= 7 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  try {
    const j = await fetchJSON(`${NHLW}/playoff-bracket/${y}`);
    const series = (j.series || []).filter(s => s.topSeedTeam && s.bottomSeedTeam);
    if (!series.length) return null;
    // Kaavio näytetään vasta, kun pudotuspelit todella ovat käynnissä: huhti–kesäkuu ja ensimmäiset parit selvillä.
    const m = now.getUTCMonth() + 1;
    if (m < 4 || m > 6) return null;
    const team = (t) => (t ? { name: txt(t.name) || txt(t.commonName) || t.abbrev, abbr: t.abbrev, logo: t.logo || t.darkLogo || null, key: `h_${slug(`${txt(t.placeName) || ''} ${txt(t.commonName) || txt(t.name)}`)}` } : null);
    const rounds = {};
    for (const s of series) (rounds[s.playoffRound] ||= []).push({ top: team(s.topSeedTeam), bottom: team(s.bottomSeedTeam), tw: s.topSeedWins ?? 0, bw: s.bottomSeedWins ?? 0, title: s.seriesTitle || '', letter: s.seriesLetter || '' });
    const names = { 1: 'First round', 2: 'Second round', 3: 'Conference finals', 4: 'Stanley Cup Final' };
    return { rounds: Object.keys(rounds).sort().map(r => ({ name: names[r] || `Round ${r}`, series: rounds[r] })) };
  } catch { return null; }
}
async function liigaPlayoffs(fetchJSON, season) {
  try {
    const j = await fetchJSON(`${LIIGA}/games?tournament=playoffs&season=${season}`);
    const all = Array.isArray(j) ? j : j?.games || [];
    // vain tämän kevään pudotuspelit (rajapinta voi palauttaa myös edellisen kauden pelejä), ja vain maalis–toukokuussa
    const m = new Date().getUTCMonth() + 1;
    if (m < 3 || m > 5) return null;
    const from = Date.UTC(Number(season), 1, 1), to = Date.now() + 10 * 24 * HOUR;
    const arr = all.filter(g => { const t = Date.parse(g.start || g.startTime || ''); return t >= from && t <= to; });
    if (!arr.length) return null;
    const ser = new Map();
    for (const g of arr) {
      const h = g.homeTeam?.teamName || g.homeTeamName, a = g.awayTeam?.teamName || g.awayTeamName; if (!h || !a) continue;
      const k = [h, a].sort().join('|');
      const s = ser.get(k) || { teams: [h, a].sort(), wins: {}, round: g.serie || g.round || null, first: g.start };
      if (g.ended) { const hg = g.homeTeam?.goals ?? g.homeTeamGoals, ag = g.awayTeam?.goals ?? g.awayTeamGoals; const w = hg > ag ? h : a; s.wins[w] = (s.wins[w] || 0) + 1; }
      ser.set(k, s);
    }
    const list = [...ser.values()].sort((a, b) => String(a.first).localeCompare(String(b.first)));
    return { rounds: [{ name: 'Playoffs', series: list.map(s => ({ top: { name: s.teams[0], key: `l_${slug(s.teams[0])}` }, bottom: { name: s.teams[1], key: `l_${slug(s.teams[1])}` }, tw: s.wins[s.teams[0]] || 0, bw: s.wins[s.teams[1]] || 0 })) }] };
  } catch { return null; }
}

// ---------- NHL: jäljellä oleva runkosarjan ohjelma ----------
async function nhlFixtures(fetchJSON, now) {
  const out = [], seen = new Set();
  let d = now.toISOString().slice(0, 10);
  for (let k = 0; k < 30 && d; k++) {
    let j; try { j = await fetchJSON(`${NHLW}/schedule/${d}`); } catch { break; }
    for (const w of j.gameWeek || []) for (const g of w.games || []) {
      if (g.gameType !== 2 || seen.has(g.id)) continue;
      seen.add(g.id);
      if (/^(OFF|FINAL)$/.test(g.gameState || '')) continue;
      if (g.homeTeam?.abbrev && g.awayTeam?.abbrev) out.push([g.homeTeam.abbrev, g.awayTeam.abbrev]);
    }
    const next = j.nextStartDate; if (!next || next <= d) break;
    if (j.regularSeasonEndDate && next > j.regularSeasonEndDate) break;
    d = next;
  }
  return out;
}

// ---------- NHL: draft-ranking ja prospektit ----------
async function draftRankings(fetchJSON) {
  const cats = [[1, 'North American skaters'], [2, 'International skaters'], [3, 'North American goalies'], [4, 'International goalies']];
  const out = [];
  let year = null;
  for (const [c, name] of cats) {
    try {
      const j = await fetchJSON(`${NHLW}/draft/rankings/now/${c}`);
      year = year || j.draftYear || null;
      const rows = (j.rankings || []).map(r => ({
        r: r.finalRank ?? r.midtermRank ?? null, mid: r.midtermRank ?? null, name: `${txt(r.firstName)} ${txt(r.lastName)}`.trim(), pos: r.positionCode || '',
        club: r.lastAmateurClub || '', lg: r.lastAmateurLeague || '', nat: r.birthCountry || '', dob: r.birthDate || null, ht: r.heightInInches || null,
      })).filter(r => r.name).sort((a, b) => (a.r ?? 999) - (b.r ?? 999)).slice(0, 40);
      if (rows.length) out.push({ cat: c, name, rows });
    } catch { /* kategoria ei ole vielä julki */ }
  }
  return out.length ? { year, cats: out } : null;
}
async function prospects(fetchJSON, abbr, now) {
  const j = await fetchJSON(`${NHLW}/prospects/${abbr}`);
  const list = [...(j.forwards || []), ...(j.defensemen || []), ...(j.goalies || [])];
  const out = [];
  await pool(list, 4, async (p) => {
    const base = { id: p.id, name: `${txt(p.firstName)} ${txt(p.lastName)}`.trim(), pos: p.positionCode || '', age: age(p.birthDate, now), nat: p.birthCountry || '' };
    try {
      const L = await fetchJSON(`${NHLW}/player/${p.id}/landing`);
      const tot = (L.seasonTotals || []).filter(x => x.gameTypeId === 2);
      const lastSeason = tot.length ? Math.max(...tot.map(x => x.season)) : null;
      const cur = tot.filter(x => x.season === lastSeason).map(x => ({
        team: txt(x.teamName) || txt(x.teamCommonName), lg: x.leagueAbbrev || '', gp: x.gamesPlayed ?? null,
        ...(p.positionCode === 'G' ? { sv: x.savePctg ?? null, gaa: x.goalsAgainstAvg ?? null, w: x.wins ?? null } : { g: x.goals ?? null, a: x.assists ?? null, pts: x.points ?? null }),
      }));
      const dd = L.draftDetails;
      out.push({ ...base, season: lastSeason, cur, draft: dd ? { y: dd.year, r: dd.round, o: dd.overallPick } : null, ht: L.heightInCentimeters || null });
    } catch { out.push(base); }
  });
  const order = { C: 0, L: 0, R: 0, D: 1, G: 2 };
  return out.sort((a, b) => (order[a.pos] ?? 0) - (order[b.pos] ?? 0) || (b.cur?.[0]?.pts ?? -1) - (a.cur?.[0]?.pts ?? -1));
}

// ---------- NHL: siirrot (ESPN) ----------
async function nhlMoves(fetchJSON, standings) {
  const j = await fetchJSON(`${ESPN}/hockey/nhl/transactions?limit=300`);
  const byName = new Map((standings || []).map(r => [slug(r.name), `h_${slug(r.name)}`]));
  const byAbbr = new Map((standings || []).map(r => [r.abbr, `h_${slug(r.name)}`]));
  const out = {};
  for (const t of j.transactions || []) {
    const k = byName.get(slug(t.team?.displayName || t.team?.name)) || byAbbr.get(t.team?.abbreviation);
    if (!k || !t.description) continue;
    (out[k] ||= []).push([String(t.date || '').slice(0, 10), t.description]);
  }
  for (const k of Object.keys(out)) out[k] = out[k].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 25);
  return out;
}

// ---------- pääfunktio ----------
export async function buildExtras({ data, outDir, fetchJSON, now = new Date(), schedGames = [], liigaAll = [] }) {
  const site = siteBase();
  const log = [];
  await mkdir(`${outDir}/rosters`, { recursive: true });
  let bundle = null;
  if (site) {
    try { bundle = await fetchJSON(`${site}/rosters/bundle.json`); } catch { bundle = null; }
  }
  const fresh = bundle?.gen && now - new Date(bundle.gen) < 12 * HOUR && !process.env.FORCE_ROSTERS;
  let rosters = fresh ? bundle.rosters : {};
  const logs = bundle?.logs && now - new Date(bundle.logsGen || 0) < 24 * HOUR ? bundle.logs : null;
  let gameLogs = logs || {};

  if (!fresh) {
    rosters = {};
    // jalkapallo: sarjataulukoiden joukkueet
    let labAgg = null;
    if (site) { try { labAgg = labAggregate(await fetchJSON(`${site}/lab/cache.json`)); } catch { labAgg = null; } }
    const fbTeams = [];
    for (const [lg, L] of Object.entries(data.football?.leagues || {})) {
      if (L.cup) continue;
      for (const grp of L.standings || []) for (const r of grp.rows || []) if (r.team?.id) fbTeams.push({ lg, team: r.team });
    }
    let fOk = 0, fBad = 0;
    await pool(fbTeams, 6, async ({ lg, team }) => {
      try { const r = await footballRoster(fetchJSON, lg, team, labAgg, now); if (r.players.length) { rosters[`f_${team.id}`] = { ...r, lg, name: team.name }; fOk++; } } catch { fBad++; }
    });
    log.push(`football rosters ${fOk}/${fbTeams.length}`);
    // NHL
    const nhlRows = data.hockey?.nhl?.standings || [];
    let nOk = 0;
    await pool(nhlRows, 4, async (r) => {
      try { const x = await nhlRoster(fetchJSON, r.abbr, now); rosters[`h_${slug(r.name)}`] = { ...x, lg: 'nhl', name: r.name, abbr: r.abbr }; nOk++; } catch { /* jatketaan */ }
    });
    log.push(`NHL rosters ${nOk}/${nhlRows.length}`);
    // NHL:n loukkaantumiset (ESPN)
    try {
      const inj = await fetchJSON(`${ESPN}/hockey/nhl/injuries`);
      for (const t of inj.injuries || []) {
        const k = `h_${slug(t.displayName)}`; const R = rosters[k]; if (!R) continue;
        for (const i of t.injuries || []) {
          const nm = i.athlete?.displayName; const p = R.players.find(x => slug(x.name) === slug(nm));
          const v = { s: i.status || 'Out', d: i.details?.type || i.shortComment || '', ret: i.details?.returnDate || null };
          if (p) p.inj = v; else (R.extraInj ||= []).push({ name: nm, ...v });
        }
      }
      log.push('NHL injuries ok');
    } catch { log.push('NHL injuries failed'); }
    // Liiga
    const season = data.hockey?.liiga?.season;
    if (season) {
      try {
        const byTeam = await liigaPlayers(fetchJSON, season);
        for (const [k, ps] of byTeam) rosters[k] = { players: ps, lg: 'liiga', name: (data.hockey.liiga.standings || []).find(r => `l_${slug(r.team.name)}` === k)?.team.name || k };
        log.push(`Liiga rosters ${byTeam.size}`);
      } catch { log.push('Liiga rosters failed'); }
    }
  } else log.push(`rosters reused (${Object.keys(rosters).length} teams)`);

  // NHL:n pelaajalokit kerran vuorokaudessa
  if (!logs) {
    gameLogs = {};
    const ids = Object.entries(rosters).filter(([k]) => k.startsWith('h_')).flatMap(([, R]) => R.players.filter(p => p.gp > 0).map(p => p.id));
    let ok = 0;
    await pool(ids, 6, async (id) => { try { gameLogs[id] = await nhlGameLog(fetchJSON, id); ok++; } catch { /* jatketaan */ } });
    log.push(`NHL game logs ${ok}/${ids.length}`);
  }

  // tiedostot
  for (const [k, R] of Object.entries(rosters)) {
    const out = { ...R, key: k, gen: fresh ? bundle.gen : now.toISOString() };
    if (k.startsWith('h_')) out.players = R.players.map(p => ({ ...p, log: gameLogs[p.id] || null }));
    await writeFile(`${outDir}/rosters/${k}.json`, JSON.stringify(out));
  }
  await writeFile(`${outDir}/rosters/bundle.json`, JSON.stringify({ gen: fresh ? bundle.gen : now.toISOString(), rosters, logs: gameLogs, logsGen: logs ? bundle.logsGen : now.toISOString() }));

  // pörssit
  const lgName = (lg) => (lg === 'nhl' ? 'NHL' : lg === 'liiga' ? 'Liiga' : data.football?.leagues?.[lg]?.name || lg);
  const leaders = {};
  const byLg = {};
  for (const [k, R] of Object.entries(rosters)) for (const p of R.players) (byLg[R.lg] ||= []).push({ ...p, team: k, teamName: R.name });
  const top = (list, f, n = 10, filt = () => true) => list.filter(p => f(p) != null && filt(p)).sort((a, b) => f(b) - f(a)).slice(0, n).map(p => [p.id, p.name, p.team, p.teamName, f(p)]);
  for (const [lg, list] of Object.entries(byLg)) {
    if (lg === 'nhl' || lg === 'liiga') {
      const gpMax = Math.max(1, ...list.map(p => p.gp || 0));
      leaders[lg] = { name: lgName(lg), cats: [
        { name: 'Points', rows: top(list, p => p.pts) }, { name: 'Goals', rows: top(list, p => p.goals) }, { name: 'Assists', rows: top(list, p => p.ast) },
        { name: 'Plus/minus', rows: top(list, p => p.pm) },
        { name: 'Save percentage', dec: 3, rows: top(list, p => p.svp, 10, p => p.g === 'G' && p.gp >= Math.max(3, gpMax * 0.3)) },
      ] };
    } else {
      leaders[lg] = { name: lgName(lg), cats: [
        { name: 'Goals', rows: top(list, p => p.goals) }, { name: 'Assists', rows: top(list, p => p.ast) },
        { name: 'Goals + assists', rows: top(list, p => (p.goals ?? 0) + (p.ast ?? 0) || null) },
        ...(list.some(p => p.shots != null) ? [{ name: 'Shots', rows: top(list, p => p.shots) }] : []),
      ] };
    }
  }
  await writeFile(`${outDir}/leaders.json`, JSON.stringify({ gen: now.toISOString(), leagues: leaders }));

  // pudotuspelit
  const [nb, lp] = await Promise.all([nhlBracket(fetchJSON, now), data.hockey?.liiga?.season ? liigaPlayoffs(fetchJSON, data.hockey.liiga.season) : null]);
  // ennusteet oikealla otteluohjelmalla
  let pc = null;
  if (site) { try { pc = await fetchJSON(`${site}/proj-cache.json`); } catch { pc = null; } }
  if (!pc?.gen || now - new Date(pc.gen) > 12 * HOUR || !pc.nhlFx?.length) {
    let nhlFx = []; try { nhlFx = await nhlFixtures(fetchJSON, now); } catch { nhlFx = []; }
    pc = { gen: now.toISOString(), nhlFx };
  }
  await writeFile(`${outDir}/proj-cache.json`, JSON.stringify(pc));
  const proj = {};
  try { proj.nhl = nhlProjection(data.hockey?.nhl?.standings, { fixtures: pc.nhlFx }); } catch (e) { log.push(`NHL projection failed: ${e.message}`); }
  try { proj.liiga = liigaProjection(data.hockey?.liiga?.standings, { fixtures: (liigaAll || []).filter(g => !g.done && g.s !== 'post').map(g => [g.home.name, g.away.name]) }); } catch (e) { log.push(`Liiga projection failed: ${e.message}`); }
  // xG-data Labista (Understat, viisi suurta sarjaa): päivittyy 6 tunnin välein julkaistulla sivustolla
  let lab = null;
  if (site) { try { lab = await fetchJSON(`${site}/lab/data.json`); } catch { lab = null; } }
  const LAB_OF = { 'eng.1': 'EPL', 'esp.1': 'La_liga', 'ita.1': 'Serie_A', 'ger.1': 'Bundesliga', 'fra.1': 'Ligue_1' };
  const xgLog = [];
  for (const [lg, L] of Object.entries(data.football?.leagues || {})) {
    if (L.cup) continue;
    const mine = schedGames.filter(g => g.lg === lg);
    const labTeams = lab?.leagues?.find(x => x.key === LAB_OF[lg])?.teams || null;
    try { const pj = footballProjection(lg, L, { played: mine.filter(g => g.s === 'post' || g.s === 'in'), future: mine.filter(g => g.s === 'pre'), labTeams }); if (pj) { proj[lg] = pj; if (LAB_OF[lg]) xgLog.push(`${lg} xG ${pj.model.xg}/${pj.model.teams}`); } } catch (e) { log.push(`${lg} projection failed: ${e.message}`); }
  }
  if (xgLog.length) log.push(xgLog.join(' '));
  log.push(`projections ${Object.keys(proj).filter(k => proj[k]).join(', ')} (NHL fixtures ${pc.nhlFx?.length || 0})`);
  await writeFile(`${outDir}/playoffs.json`, JSON.stringify({ gen: now.toISOString(), nhl: nb, liiga: lp, proj }));

  // draft-ranking ja suosikin prospektit (vuorokauden välein), siirrot
  const prevDraft = site ? await fetchJSON(`${site}/draft.json`).catch(() => null) : null;
  let draft = prevDraft?.gen && now - new Date(prevDraft.gen) < 24 * HOUR ? prevDraft : null;
  if (!draft) {
    draft = { gen: now.toISOString(), rankings: null, prospects: {} };
    try { draft.rankings = await draftRankings(fetchJSON); } catch { draft.rankings = null; }
    const favs = (data.favorites || []).filter(f => f.sport === 'hockey').flatMap(f => f.ids || []).filter(a => /^[A-Z]{3}$/.test(a));
    const nhlAbbr = new Set((data.hockey?.nhl?.standings || []).map(r => r.abbr));
    for (const ab of favs.filter(a => nhlAbbr.has(a))) {
      const r = (data.hockey.nhl.standings || []).find(x => x.abbr === ab);
      try { draft.prospects[`h_${slug(r.name)}`] = await prospects(fetchJSON, ab, now); } catch { /* ei prospekteja */ }
    }
  }
  await writeFile(`${outDir}/draft.json`, JSON.stringify(draft));
  log.push(`draft rankings ${draft.rankings ? draft.rankings.cats.length + ' lists' : 'not out yet'}, prospects ${Object.values(draft.prospects || {}).map(x => x.length).join('/') || 0}`);
  let moves = {};
  try { moves = await nhlMoves(fetchJSON, data.hockey?.nhl?.standings); log.push(`NHL moves ${Object.keys(moves).length} teams`); } catch { log.push('NHL moves failed'); }
  await writeFile(`${outDir}/moves.json`, JSON.stringify({ gen: now.toISOString(), teams: moves }));

  // haku
  const teams = new Map();
  for (const [lg, L] of Object.entries(data.football?.leagues || {})) for (const grp of L.standings || []) for (const r of grp.rows || []) teams.set(teamKey(lg, r.team), [teamKey(lg, r.team), r.team.name, L.short, r.team.logo || null]);
  for (const r of data.hockey?.nhl?.standings || []) teams.set(`h_${slug(r.name)}`, [`h_${slug(r.name)}`, r.name, 'NHL', r.logo || null]);
  for (const r of data.hockey?.liiga?.standings || []) teams.set(`l_${slug(r.team.name)}`, [`l_${slug(r.team.name)}`, r.team.name, 'Liiga', null]);
  const players = [];
  for (const [k, R] of Object.entries(rosters)) for (const p of R.players) players.push([p.id, p.name, k, p.pos || p.g, R.lg === 'nhl' ? 'NHL' : R.lg === 'liiga' ? 'Liiga' : data.football?.leagues?.[R.lg]?.short || R.lg]);
  await writeFile(`${outDir}/search.json`, JSON.stringify({ teams: [...teams.values()], players }));

  // joukkueiden värit (ESPN: pääväri ja varaväri) kokoonpanokenttää varten, haetaan kerran viikossa
  try {
    let col = null;
    if (site) { try { col = await fetchJSON(`${site}/colors.json`); } catch { col = null; } }
    if (!col?.gen || now - new Date(col.gen) > 7 * 24 * HOUR || !Object.keys(col.teams || {}).length) {
      const teamsC = {};
      const hex = (x) => (/^[0-9a-f]{6}$/i.test(String(x || '')) ? `#${String(x).toLowerCase()}` : null);
      const paths = [...Object.entries(data.football?.leagues || {}).map(([lg]) => [`soccer/${lg}`, 'f']), ['hockey/nhl', 'h']];
      let ok = 0;
      for (const [path, kind] of paths) {
        try {
          const j = await fetchJSON(`${ESPN}/${path}/teams?limit=400`);
          for (const t of j.sports?.[0]?.leagues?.[0]?.teams || []) {
            const T = t.team || t; const c = hex(T.color), a = hex(T.alternateColor);
            if (!c) continue;
            const key = kind === 'h' ? `h_${slug(T.displayName)}` : `f_${T.id}`;
            teamsC[key] = a ? [c, a] : [c];
          }
          ok++;
        } catch { /* seuraava sarja */ }
      }
      col = { gen: now.toISOString(), teams: { ...(col?.teams || {}), ...teamsC } };
      log.push(`team colours ${Object.keys(teamsC).length} (${ok}/${paths.length} leagues)`);
    } else log.push(`team colours reused (${Object.keys(col.teams).length})`);
    await writeFile(`${outDir}/colors.json`, JSON.stringify(col));
  } catch (e) { log.push(`team colours failed (${e.message})`); }

  // ottelukohtaiset pelipaidat (Sofascore, kun kokoonpanot on julkistettu)
  try { log.push(await buildKits({ data, outDir, fetchJSON, site, now, schedGames })); } catch (e) { log.push(`kits failed (${e.message})`); }

  // viikkokatsaus suosikeista
  try { log.push(await buildWeekly({ data, outDir, fetchJSON, site, now })); } catch (e) { log.push(`weekly failed (${e.message})`); }

  return log.join(', ');
}
