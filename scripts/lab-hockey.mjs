// Rink & Pitch Lab – jääkiekko (NHL + Liiga).
// NHL: ottelutapahtumat (play-by-play) -> oma xG-malli (etäisyys, kulma, laukaustyyppi, paluukiekko, hyökkäys),
//      laukausosuudet 5v5, PDO, maalivahtien GSAx, Blackhawks-erikoisosio. Tilastot: NHL Stats API.
// Liiga: liiga.fi/api/v2 (Liigan oma xG, Corsi, PDO, ylivoima/alivoima, luistelu).
// Kirjoittaa lab/hockey.json ja otteluvälimuistin lab/hockey-cache.json.

const NHLW = 'https://api-web.nhle.com/v1';
const NHLS = 'https://api.nhle.com/stats/rest/en';
const LIIGA = 'https://liiga.fi/api/v2';
const CACHE_V = 1;

export const H_FOCUS = { team: 'Chicago Blackhawks', abbr: 'CHI', short: 'Blackhawks', color: '#CF0A2C', league: 'NHL' };

export const H_AXES = [
  ['shotshare', 'Shots', 'Who has the puck more: share of 5v5 shot attempts (Corsi) in the NHL, share of unblocked even-strength shots in Liiga.'],
  ['chances', 'Chances', 'Share of expected goals: at 5v5 in the NHL, in all situations in Liiga.'],
  ['attack', 'Attack', 'Expected goals for per game.'],
  ['defence', 'Defence', 'Expected goals against per game. Higher percentile means less allowed.'],
  ['finishing', 'Finishing', 'Shooting percentage at even strength.'],
  ['goaltending', 'Saves', 'Save percentage at even strength.'],
  ['pp', 'PP', 'Power-play conversion rate.'],
  ['pk', 'PK', 'Penalty-kill success rate.'],
];
const DIR = { shotshare: true, chances: true, attack: true, defence: false, finishing: true, goaltending: true, pp: true, pk: true };

const SHOT_TYPES = ['wrist', 'snap', 'slap', 'backhand', 'tip-in', 'deflected', 'wrap-around', 'bat', 'poke', 'between-legs', 'cradle'];
const TYPE_ADJ = [0, 0.05, 0.1, -0.15, 0.35, 0.3, -0.35, 0, 0, 0.2, 0.2];
const STR = ['5v5', 'PP', 'SH', 'EV', 'EN', 'EA']; // EV = 4v4/3v3, EN = tyhjä maali, EA = oma maalivahti pois
const RES = ['blocked', 'missed', 'sog', 'goal'];

const P_COLS = ['id', 'name', 'team', 'lg', 'g', 'gp', 'toi', 'goals', 'assists', 'points', 'shots', 'ixg', 'svpct', 'gsax'];
const P_KEYS = ['p60', 'g60', 'ixg60', 'shots60', 'hd60', 'phys60', 'cfpct', 'svpct', 'gsax'];
const P_LABELS = [
  ['p60', 'Points per 60', 'goals and assists per 60 minutes'],
  ['g60', 'Goals per 60', 'all situations'],
  ['ixg60', 'Individual xG per 60', 'quality of his own shots'],
  ['shots60', 'Shots per 60', 'shots on goal'],
  ['hd60', 'High-danger shots per 60', 'NHL only: from the slot and crease'],
  ['phys60', 'Hits and blocks per 60', 'NHL only'],
  ['cfpct', 'On-ice shot share', 'Liiga only: Corsi % while he plays'],
  ['svpct', 'Save percentage', 'goalies'],
  ['gsax', 'Goals saved above expected', 'goalies, season total'],
];
const TAGS = ['Sniper', 'Shot volume', 'Gets to the slot', 'Playmaker', 'Physical', 'Drives play', 'Finishing above expected', 'Finishing below expected', 'Stealing games', 'Struggling in net'];

// ---------- apurit ----------
const toNum = (v) => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.').replace('%', '')); return Number.isFinite(n) ? n : null; };
const frac = (v) => { const n = toNum(v); return n == null ? null : n > 1.5 ? n / 100 : n; };
const pdoN = (v) => { const n = toNum(v); return n == null ? null : n > 3 ? n / 100 : n; };
const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
const secs = (t) => { const m = String(t || '').match(/(\d+):(\d+)/); return m ? +m[1] * 60 + +m[2] : 0; };
const sig = (z) => 1 / (1 + Math.exp(-z));
const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const fact = [1]; for (let i = 1; i <= 14; i++) fact[i] = fact[i - 1] * i;
const pois = (l, k) => Math.exp(-l) * l ** k / fact[k];
function outcome(a, b) { let w = 0, d = 0, l = 0; for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) { const p = pois(a, i) * pois(b, j); if (i > j) w += p; else if (i === j) d += p; else l += p; } const t = w + d + l; return { w: w / t, d: d / t, l: l / t }; }

export function nhlSeason(now) { const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1; return m >= 7 ? `${y}${y + 1}` : `${y - 1}${y}`; }
export function liigaSeason(now) { const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1; return m >= 7 ? y + 1 : y; }

// ---------- NHL: ottelutapahtumat ----------
export function rawXg(s) { // s = [side, x, y, type, str, res, per, sec, shooter, goalie, reb, rush, sd]
  const dx = Math.max(0.5, 89 - s[1]), dy = Math.abs(s[2]);
  const dist = Math.hypot(dx, dy);
  let ang = Math.atan2(dy, dx) * 180 / Math.PI; if (s[1] > 89) ang = 90 + (s[1] - 89) * 3;
  let z = -0.15 - 0.062 * dist - 0.012 * ang + (TYPE_ADJ[s[3]] ?? 0) + (s[10] ? 0.85 : 0) + (s[11] ? 0.3 : 0);
  if (s[4] === 1) z += 0.25; else if (s[4] === 2) z += 0.1; else if (s[4] === 5) z += 0.2;
  return z;
}
const isHD = (s) => { const dx = 89 - s[1], dy = Math.abs(s[2]); return dx > -2 && Math.hypot(dx, dy) < 25 && dy < 12; };

export function parsePbp(j) {
  const homeId = j.homeTeam?.id, awayId = j.awayTeam?.id;
  const teamOf = new Map(), names = {};
  for (const r of j.rosterSpots || []) {
    teamOf.set(r.playerId, r.teamId);
    const nm = `${r.firstName?.default ?? ''} ${r.lastName?.default ?? ''}`.trim();
    names[r.playerId] = [nm, r.positionCode || '', r.teamId === homeId ? j.homeTeam?.abbrev : j.awayTeam?.abbrev];
  }
  const shots = [], ev = {}; // ev[pid] = [hits, blocks, takeaways, giveaways]
  const bump = (pid, k) => { if (pid == null) return; (ev[pid] ||= [0, 0, 0, 0])[k]++; };
  const score = [0, 0];
  let lastShot = null, lastPlay = null;
  for (const p of j.plays || []) {
    const per = p.periodDescriptor?.number || 1, ptype = p.periodDescriptor?.periodType || 'REG';
    if (ptype === 'SO' || per >= 5 && j.gameType !== 3) continue;
    const sec = (per - 1) * 1200 + secs(p.timeInPeriod);
    const d = p.details || {}, k = p.typeDescKey;
    if (k === 'hit') bump(d.hittingPlayerId, 0);
    if (k === 'blocked-shot') bump(d.blockingPlayerId, 1);
    if (k === 'takeaway') bump(d.playerId, 2);
    if (k === 'giveaway') bump(d.playerId, 3);
    const isShot = k === 'shot-on-goal' || k === 'missed-shot' || k === 'blocked-shot' || k === 'goal';
    if (isShot && d.xCoord != null && d.yCoord != null) {
      const shooter = d.shootingPlayerId ?? d.scoringPlayerId;
      let team = teamOf.get(shooter);
      if (team == null) team = k === 'blocked-shot' ? (d.eventOwnerTeamId === homeId ? awayId : homeId) : d.eventOwnerTeamId;
      const side = team === homeId ? 0 : team === awayId ? 1 : -1;
      if (side >= 0) {
        // hyökkäyssuunta: hyökkäysalueella maali on samalla puolella kuin laukaus, muuten puolustuspuolen kautta
        const homeAttacksRight = p.homeTeamDefendingSide ? p.homeTeamDefendingSide === 'left' : null;
        let netRight;
        if (d.zoneCode === 'O' && k !== 'blocked-shot') netRight = d.xCoord >= 0;
        else if (homeAttacksRight != null) netRight = side === 0 ? homeAttacksRight : !homeAttacksRight;
        else netRight = d.xCoord >= 0;
        const x = netRight ? d.xCoord : -d.xCoord, y = netRight ? d.yCoord : -d.yCoord;
        const sc = String(p.situationCode || '1551').padStart(4, '0');
        const awayG = +sc[0], awaySk = +sc[1], homeSk = +sc[2], homeG = +sc[3];
        const mySk = side === 0 ? homeSk : awaySk, thSk = side === 0 ? awaySk : homeSk, myG = side === 0 ? homeG : awayG, thG = side === 0 ? awayG : homeG;
        const str = thG === 0 ? 4 : myG === 0 ? 5 : mySk > thSk ? 1 : mySk < thSk ? 2 : mySk === 5 ? 0 : 3;
        const res = k === 'goal' ? 3 : k === 'shot-on-goal' ? 2 : k === 'missed-shot' ? 1 : 0;
        const reb = lastShot && lastShot.side === side && lastShot.per === per && sec - lastShot.sec <= 3 && lastShot.res !== 0 ? 1 : 0;
        let rush = 0;
        if (lastPlay && lastPlay.per === per && sec - lastPlay.sec <= 4 && lastPlay.x != null) {
          const px = netRight ? lastPlay.x : -lastPlay.x; if (px < 25) rush = 1;
        }
        const ti = Math.max(0, SHOT_TYPES.indexOf(String(d.shotType || 'wrist').toLowerCase()));
        const sd = Math.max(-3, Math.min(3, side === 0 ? score[0] - score[1] : score[1] - score[0]));
        shots.push([side, Math.round(x), Math.round(y), ti, str, res, per, sec, shooter ?? null, d.goalieInNetId ?? null, reb, rush, sd]);
        if (k !== 'blocked-shot') lastShot = { side, per, sec, res };
      }
      if (k === 'goal') { if (side === 0) score[0]++; else if (side === 1) score[1]++; }
    }
    if (d.xCoord != null) lastPlay = { per, sec, x: d.xCoord };
  }
  // maalien syöttäjät
  const ast = {};
  for (const p of j.plays || []) if (p.typeDescKey === 'goal' && p.periodDescriptor?.periodType !== 'SO') for (const a of [p.details?.assist1PlayerId, p.details?.assist2PlayerId]) if (a != null) ast[a] = (ast[a] || 0) + 1;
  return {
    m: { d: String(j.gameDate || '').slice(0, 10), h: j.homeTeam?.abbrev, a: j.awayTeam?.abbrev, hs: j.homeTeam?.score ?? score[0], as: j.awayTeam?.score ?? score[1], ot: j.gameOutcome?.lastPeriodType === 'OT' ? 'OT' : j.gameOutcome?.lastPeriodType === 'SO' ? 'SO' : '', s: shots, e: ev },
    names,
  };
}

// ---------- pääfunktio ----------
export async function buildHockey(ctx0, prevCache) {
  const status = [];
  const track = async (name, fn) => { try { const v = await fn(); status.push({ name, ok: true }); return v; } catch (e) { status.push({ name, ok: false, error: e.message }); console.warn(`! ${name}: ${e.message}`); return null; } };
  const ctx = { ...ctx0, status, track };
  const { getJSON, pool, percentile, r2, NOW } = ctx;
  const cache = prevCache?.v === CACHE_V ? prevCache : { v: CACHE_V, g: {}, names: {} };
  const season = nhlSeason(NOW), lSeason = liigaSeason(NOW);
  const leagues = [];
  let xgC = null;
  let focus = null, players = { cols: P_COLS, keys: P_KEYS, labels: P_LABELS, tags: TAGS, rows: [] };
  const pRows = [];

  // ===== NHL =====
  const st = await track('NHL standings', () => getJSON(`${NHLW}/standings/now`));
  const teamsNHL = (st?.standings || []).map(r => ({ abbr: r.teamAbbrev?.default, title: r.teamName?.default, short: r.teamCommonName?.default || r.teamName?.default, gp: r.gamesPlayed, w: r.wins, l: r.losses, otl: r.otLosses, pts: r.points, pct: r.pointPctg, gf: r.goalFor, ga: r.goalAgainst, seq: r.leagueSequence, conf: r.conferenceName, div: r.divisionName })).filter(t => t.abbr);
  if (teamsNHL.length) {
    const sched = new Map();
    await pool(teamsNHL, 4, async (t) => {
      const j = await track(`NHL schedule ${t.abbr}`, () => getJSON(`${NHLW}/club-schedule-season/${t.abbr}/${season}`));
      for (const g of j?.games || []) if (g.gameType === 2) sched.set(g.id, g);
    });
    const done = [...sched.values()].filter(g => g.gameState === 'OFF' || g.gameState === 'FINAL');
    const todo = done.filter(g => !cache.g[g.id]);
    console.log(`NHL play-by-play: ${todo.length} new games to fetch, ${Object.keys(cache.g).length} cached`);
    let got = 0, miss = 0;
    await pool(todo, 6, async (g) => {
      try { const { m, names } = parsePbp(await getJSON(`${NHLW}/gamecenter/${g.id}/play-by-play`)); cache.g[g.id] = m; Object.assign(cache.names, names); got++; } catch { miss++; }
    });
    status.push({ name: `NHL play-by-play: ${got} new${miss ? `, ${miss} failed` : ''}`, ok: miss <= Math.max(3, todo.length * 0.1) });
    const ids = new Set(done.map(g => String(g.id)));
    for (const id of Object.keys(cache.g)) if (!ids.has(id)) delete cache.g[id];
    const games = Object.entries(cache.g).map(([id, m]) => ({ id, ...m })).sort((a, b) => a.d.localeCompare(b.d));

    // xG-mallin kalibrointi: mallin xG-summa = toteutuneet maalit (ilman tyhjiä maaleja)
    const fen = games.flatMap(g => g.s.filter(s => s[5] > 0 && s[4] !== 4));
    const goals = fen.filter(s => s[5] === 3).length;
    let lo = -4, hi = 4;
    for (let i = 0; i < 40 && fen.length; i++) { const c = (lo + hi) / 2; const tot = sum(fen, s => sig(rawXg(s) + c)); if (tot > goals) hi = c; else lo = c; }
    const C = (lo + hi) / 2;
    xgC = C;
    const xg = (s) => (s[5] === 0 ? 0 : s[4] === 4 ? 0 : Math.min(0.95, sig(rawXg(s) + C)));
    status.push({ name: `NHL xG model calibrated on ${fen.length} unblocked shots and ${goals} goals`, ok: fen.length > 1000 });

    // joukkueet
    const A = new Map(teamsNHL.map(t => [t.abbr, { t, n: 0, cf5: 0, ca5: 0, xgf5: 0, xga5: 0, gf5: 0, ga5: 0, sf5: 0, sa5: 0, xgf: 0, xga: 0, hdf: 0, hda: 0, sd: { '-1': [0, 0], '0': [0, 0], '1': [0, 0] } }]));
    const lgGrid = grid0();
    for (const g of games) {
      for (const [side, ab, op] of [[0, g.h, g.a], [1, g.a, g.h]]) {
        const a = A.get(ab); if (!a) continue; a.n++;
        for (const s of g.s) {
          const mine = s[0] === side, v = xg(s);
          if (s[4] === 0) {
            if (mine) { a.cf5++; a.xgf5 += v; if (s[5] >= 2) a.sf5++; if (s[5] === 3) a.gf5++; const k = String(Math.sign(s[12])); a.sd[k][0]++; }
            else { a.ca5++; a.xga5 += v; if (s[5] >= 2) a.sa5++; if (s[5] === 3) a.ga5++; const k = String(-Math.sign(s[12])); a.sd[k][1]++; }
          }
          if (s[4] !== 4) { if (mine) { a.xgf += v; if (s[5] > 0 && isHD(s)) a.hdf++; } else { a.xga += v; if (s[5] > 0 && isHD(s)) a.hda++; } }
          if (mine && s[4] === 0 && s[5] > 0) addGrid(lgGrid, s, v);
        }
      }
    }
    const sumT = await track('NHL team stats', () => getJSON(`${NHLS}/team/summary?isAggregate=false&isGame=false&cayenneExp=${encodeURIComponent(`gameTypeId=2 and seasonId<=${season} and seasonId>=${season}`)}`));
    const bySum = new Map((sumT?.data || []).map(r => [normName(r.teamFullName), r]));
    const rows = [...A.values()].map(a => {
      const t = a.t, sm = bySum.get(normName(t.title)) || {};
      const n = a.n || 1;
      const fin = a.sf5 ? a.gf5 / a.sf5 : null, gt = a.sa5 ? 1 - a.ga5 / a.sa5 : null;
      const m = {
        shotshare: a.cf5 + a.ca5 ? a.cf5 / (a.cf5 + a.ca5) : null, chances: a.xgf5 + a.xga5 ? a.xgf5 / (a.xgf5 + a.xga5) : null,
        attack: a.n ? a.xgf / n : null, defence: a.n ? a.xga / n : null, finishing: fin, goaltending: gt,
        pp: frac(sm.powerPlayPct), pk: frac(sm.penaltyKillPct),
      };
      return { a, t, m, pdo: fin != null && gt != null ? fin + gt : null, fo: frac(sm.faceoffWinPct) };
    });
    const lg = finishLeague('NHL', 'NHL', rows.map(r => ({
      title: r.t.title, m: r.m, pdo: r.pdo,
      out: {
        title: r.t.title, abbr: r.t.abbr, short: r.t.short, conf: r.t.conf, div: r.t.div, gp: r.t.gp, w: r.t.w, l: r.t.l, otl: r.t.otl, pts: r.t.pts, pct: r2(r.t.pct, 3), gf: r.t.gf, ga: r.t.ga,
        xgf: r2(r.a.xgf, 1), xga: r2(r.a.xga, 1), cf5: r2(r.m.shotshare, 3), xg5: r2(r.m.chances, 3), sh5: r2(r.m.finishing, 3), sv5: r2(r.m.goaltending, 3), pdo: r2(r.pdo, 3),
        pp: r2(r.m.pp, 3), pk: r2(r.m.pk, 3), fo: r2(r.fo, 3), hdf: r2(r.a.n ? r.a.hdf / r.a.n : null, 1), hda: r2(r.a.n ? r.a.hda / r.a.n : null, 1),
        cfTrail: r2(share(r.a.sd['-1']), 3), cfTied: r2(share(r.a.sd['0']), 3), cfLead: r2(share(r.a.sd['1']), 3), seq: r.t.seq,
      },
    })), { percentile, r2 }, (a, b) => (b.out.pct ?? 0) - (a.out.pct ?? 0) || b.out.pts - a.out.pts);
    lg.hasXg = true; lg.xgSource = 'Lab model from NHL play-by-play';
    lg.scoreFx = (() => { const all = [...A.values()]; const tr = sum(all, a => a.sd['-1'][0]) , trA = sum(all, a => a.sd['-1'][1]), ld = sum(all, a => a.sd['1'][0]), ldA = sum(all, a => a.sd['1'][1]); return { trail: r2(tr / (tr + trA || 1), 3), lead: r2(ld / (ld + ldA || 1), 3) }; })();
    leagues.push(lg);

    // pelaajat
    const ag = new Map(); // pid -> {ixg, icf, sog, hd, goals, hits, blk, tk, gv, xgaF, gaF}
    const P = (pid) => { if (!ag.has(pid)) ag.set(pid, { ixg: 0, icf: 0, hd: 0, hits: 0, blk: 0, tk: 0, gv: 0, xgaF: 0, gaF: 0, ixgGoals: 0 }); return ag.get(pid); };
    for (const g of games) {
      for (const s of g.s) {
        if (s[8] != null && s[4] !== 4) { const p = P(s[8]); p.icf++; if (s[5] > 0) { p.ixg += xg(s); if (isHD(s)) p.hd++; } }
        if (s[9] != null && s[5] > 0 && s[4] !== 4) { const p = P(s[9]); p.xgaF += xg(s); if (s[5] === 3) p.gaF++; }
      }
      for (const [pid, e] of Object.entries(g.e || {})) { const p = P(+pid); p.hits += e[0]; p.blk += e[1]; p.tk += e[2]; p.gv += e[3]; }
    }
    const pageAll = async (path) => {
      const out = [];
      for (let start = 0; start < 3000; start += 100) {
        const j = await getJSON(`${NHLS}/${path}?isAggregate=false&isGame=false&start=${start}&limit=100&cayenneExp=${encodeURIComponent(`gameTypeId=2 and seasonId<=${season} and seasonId>=${season}`)}`);
        const d = j?.data || []; out.push(...d); if (d.length < 100) break;
      }
      return out;
    };
    const sk = await track('NHL skater stats', () => pageAll('skater/summary')) || [];
    const gk = await track('NHL goalie stats', () => pageAll('goalie/summary')) || [];
    const abbrTitle = new Map(teamsNHL.map(t => [t.abbr, t.title]));
    for (const r of sk) {
      const toi = (toNum(r.timeOnIcePerGame) || 0) * (r.gamesPlayed || 0) / 60;
      if (toi < 100) continue;
      const a = ag.get(r.playerId) || P(r.playerId);
      const team = abbrTitle.get(String(r.teamAbbrevs || '').split(',').pop().trim()) || String(r.teamAbbrevs || '');
      pRows.push({ id: `n${r.playerId}`, name: r.skaterFullName, team, lg: 'NHL', g: r.positionCode === 'D' ? 'D' : 'F', gp: r.gamesPlayed, toi, goals: r.goals, assists: r.assists, points: r.points, shots: r.shots, ixg: r2(a.ixg, 1), hd: a.hd, phys: a.hits + a.blk, cfpct: null, svpct: null, gsax: null });
    }
    for (const r of gk) {
      const toi = (toNum(r.timeOnIce) || 0) / 60;
      if (toi < 200) continue;
      const a = ag.get(r.playerId);
      const team = abbrTitle.get(String(r.teamAbbrevs || '').split(',').pop().trim()) || String(r.teamAbbrevs || '');
      pRows.push({ id: `n${r.playerId}`, name: r.goalieFullName, team, lg: 'NHL', g: 'G', gp: r.gamesPlayed, toi, goals: 0, assists: r.assists || 0, points: r.points || 0, shots: null, ixg: null, svpct: frac(r.savePct), gsax: a ? r2(a.xgaF - a.gaF, 1) : null });
    }
    status.push({ name: `NHL players: ${pRows.length}`, ok: pRows.length > 300 });

    // Blackhawks
    focus = buildFocus(lg, games, xg, teamsNHL, pRows, cache, ctx, sched, lgGrid);
    // Blackhawksin vaihtotiedot: kentällä-tilastot, hyökkäysketjut ja puolustusparit
    if (focus) {
      cache.sh ||= {};
      const chiGames = games.filter(g => g.h === H_FOCUS.abbr || g.a === H_FOCUS.abbr);
      const need = chiGames.filter(g => !cache.sh[g.id]);
      let sOk = 0;
      await pool(need, 4, async (g) => {
        try {
          const j = await getJSON(`${NHLS}/shiftcharts?cayenneExp=${encodeURIComponent(`gameId=${g.id}`)}`);
          const by = {};
          for (const r of j?.data || []) {
            if (r.teamAbbrev !== H_FOCUS.abbr || (r.typeCode != null && r.typeCode !== 517) || !r.startTime || !r.endTime) continue;
            (by[r.playerId] ||= []).push([r.period, secs(r.startTime), secs(r.endTime)]);
            if (!cache.names[r.playerId]) cache.names[r.playerId] = [`${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), '', H_FOCUS.abbr];
          }
          if (Object.keys(by).length) { cache.sh[g.id] = by; sOk++; }
        } catch { /* jatketaan */ }
      });
      status.push({ name: `NHL shift charts: ${sOk} new of ${need.length}`, ok: sOk >= need.length * 0.8 });
      Object.assign(focus, onIce(chiGames, cache, xg, r2));
    }
  }

  // ===== Liiga =====
  const lg2 = await track('Liiga', () => buildLiiga(ctx, lSeason, pRows));
  if (lg2) leagues.push(lg2);

  // pelaajien persentiilit (liigan ja ryhmän sisällä) ja tunnisteet
  const list = pRows;
  for (const p of list) {
    const per = (v) => (v == null || !p.toi ? null : v * 60 / p.toi);
    p.m = p.g === 'G' ? { p60: null, g60: null, ixg60: null, shots60: null, hd60: null, phys60: null, cfpct: null, svpct: p.svpct, gsax: p.gsax }
      : { p60: per(p.points), g60: per(p.goals), ixg60: per(p.ixg), shots60: per(p.shots), hd60: p.lg === 'NHL' ? per(p.hd) : null, phys60: p.lg === 'NHL' ? per(p.phys) : null, cfpct: p.cfpct, svpct: null, gsax: null };
  }
  for (const L of ['NHL', 'Liiga']) for (const g of ['F', 'D', 'G']) {
    const grp = list.filter(p => p.lg === L && p.g === g), pool_ = grp.filter(p => p.toi >= (g === 'G' ? 400 : 200));
    for (const k of P_KEYS) { const vals = pool_.map(p => p.m[k]); for (const p of grp) { p.p = p.p || {}; p.p[k] = percentile(p.m[k], vals, true); } }
  }
  for (const p of list) {
    const Q = p.p || {}, t = [];
    if (p.g === 'G') { if (Q.gsax >= 85) t.push('Stealing games'); if (Q.gsax <= 15) t.push('Struggling in net'); }
    else {
      if (Q.g60 >= 85) t.push('Sniper');
      if (Q.shots60 >= 85) t.push('Shot volume');
      if (Q.hd60 >= 85) t.push('Gets to the slot');
      if (p.points - p.goals >= 8 && Q.p60 >= 80 && (p.points - p.goals) / Math.max(1, p.points) >= 0.6) t.push('Playmaker');
      if (Q.phys60 >= 85) t.push('Physical');
      if (Q.cfpct >= 80) t.push('Drives play');
      if (p.ixg != null) { const d = p.goals - p.ixg; if (d >= 4) t.push('Finishing above expected'); if (d <= -4) t.push('Finishing below expected'); }
    }
    p.tags = t.slice(0, 4);
    for (const k of Object.keys(p.m)) p.m[k] = r2(p.m[k], k === 'svpct' || k === 'cfpct' ? 3 : 2);
    p.toi = Math.round(p.toi); p.svpct = r2(p.svpct, 3);
  }
  players.rows = list.map(p => [...P_COLS.map(c => p[c] ?? null), P_KEYS.map(k => p.m[k] ?? null), P_KEYS.map(k => p.p?.[k] ?? null), p.tags.map(t => TAGS.indexOf(t))]);

  if (!leagues.length) return null;
  return {
    out: { generatedAt: NOW.toISOString(), xgC: xgC == null ? null : Math.round(xgC * 1000) / 1000, season, liigaSeason: lSeason, seasonLabel: `${season.slice(0, 4)}/${season.slice(6)}`, sport: 'hockey', axes: H_AXES, leagues, players, focus, status },
    cache,
  };
}

const share = (p) => (p[0] + p[1] ? p[0] / (p[0] + p[1]) : null);
// hyökkäysalueen ruudukko: x 25..100 jalkaa (10 saraketta), y -42.5..42.5 (9 riviä)
function grid0() { return Array.from({ length: 9 }, () => Array(10).fill(0)); }
function addGrid(G, s, v) { const c = Math.floor((Math.min(99.9, Math.max(25, s[1])) - 25) / 7.5), r = Math.floor((Math.min(42.4, Math.max(-42.5, s[2])) + 42.5) / (85 / 9)); G[r][c] += v; }

function finishLeague(key, name, rows, { percentile, r2 }, sorter) {
  for (const k of Object.keys(DIR)) { const vals = rows.map(r => r.m[k]); for (const r of rows) { r.p = r.p || {}; r.p[k] = percentile(r.m[k], vals, DIR[k]); } }
  const pdoVals = rows.map(r => r.pdo);
  for (const r of rows) { r.pdoP = percentile(r.pdo, pdoVals, true); r.style = archetype(r.p.shotshare, r.pdoP); r.read = readStyle(r.out.short || r.title, r.p); }
  rows.sort(sorter);
  rows.forEach((r, i) => { r.out.rank = i + 1; });
  const keys = Object.keys(DIR);
  const teams = rows.map(r => ({ ...r.out, p: r.p, pdoP: r.pdoP, style: r.style, read: r.read }));
  for (const t of teams) {
    t.similar = teams.filter(o => o.title !== t.title).map(o => { const ks = keys.filter(k => t.p[k] != null && o.p[k] != null); if (ks.length < 5) return null; const d = Math.sqrt(sum(ks, k => (t.p[k] - o.p[k]) ** 2)); return { team: o.title, sim: Math.max(0, Math.round(100 * (1 - d / (Math.sqrt(ks.length) * 100)))) }; }).filter(Boolean).sort((a, b) => b.sim - a.sim).slice(0, 3);
  }
  return { key, name, short: name, teams };
}
function archetype(ss, pdoP) {
  if (ss == null || pdoP == null) return 'Middle of the pack';
  if (ss >= 60 && pdoP >= 60) return 'Dominant';
  if (ss >= 60 && pdoP < 40) return 'Better than the results';
  if (ss < 40 && pdoP >= 60) return 'Riding the bounces';
  if (ss < 40 && pdoP < 40) return 'Struggling';
  return 'Middle of the pack';
}
const joinAnd = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
function readStyle(name, p) {
  const STRONG = { shotshare: 'have the puck more than most', chances: 'win the battle for good chances', attack: 'create a lot', defence: 'give up very little', finishing: 'finish their chances well', goaltending: 'get strong goaltending', pp: 'have a dangerous power play', pk: 'kill penalties well' };
  const WEAK = { shotshare: 'they spend a lot of time defending', chances: 'they lose the battle for good chances', attack: 'they struggle to create', defence: 'they give up plenty of chances', finishing: 'the shots are not going in', goaltending: 'the goaltending is letting them down', pp: 'the power play is not working', pk: 'the penalty kill leaks goals' };
  const ax = Object.entries(p).filter(([, v]) => v != null);
  const strong = ax.filter(([, v]) => v >= 70).sort((a, b) => b[1] - a[1]).slice(0, 2), weak = ax.filter(([, v]) => v <= 30).sort((a, b) => a[1] - b[1]).slice(0, 2);
  let s = strong.length ? `${name} ${joinAnd(strong.map(([k]) => STRONG[k]))}.` : weak.length ? `${name} have no standout strengths in the numbers right now.` : `${name} sit close to the league average on most measures.`;
  if (weak.length) s += ` ${strong.length ? 'On the other hand' : 'Most worrying'}, ${joinAnd(weak.map(([k]) => WEAK[k]))}.`;
  return s;
}

function buildFocus(lg, games, xg, teamsNHL, pRows, cache, ctx, sched, lgGrid) {
  const { r2, NOW } = ctx;
  const F = H_FOCUS, row = lg.teams.find(t => t.abbr === F.abbr);
  if (!row) return null;
  const title = (ab) => teamsNHL.find(t => t.abbr === ab)?.title || ab;
  const nm = (pid) => cache.names[pid]?.[0] || '';
  const mine = games.filter(g => g.h === F.abbr || g.a === F.abbr);
  const gf = grid0(), ga = grid0();
  const list = mine.map(g => {
    const side = g.h === F.abbr ? 0 : 1, home = side === 0;
    const P = (fn) => [fn(s => s[0] === side), fn(s => s[0] !== side)];
    const cnt = (filt) => P(us => g.s.filter(s => us(s) && filt(s)).length);
    const xs = (filt) => P(us => r2(sum(g.s.filter(s => us(s) && filt(s)), xg), 2));
    for (const s of g.s) if (s[4] === 0 && s[5] > 0) addGrid(s[0] === side ? gf : ga, s, xg(s));
    const ev = g.e || {};
    const teamPids = (abbr) => Object.keys(ev).filter(pid => cache.names[pid]?.[2] === abbr);
    const evSum = (abbr, k) => sum(teamPids(abbr), pid => ev[pid][k]);
    return {
      id: g.id, date: g.d, home, opp: title(home ? g.a : g.h), oppAbbr: home ? g.a : g.h, gf: home ? g.hs : g.as, ga: home ? g.as : g.hs, ot: g.ot,
      xg: xs(s => s[4] !== 4), xg5: xs(s => s[4] === 0), cf: cnt(s => s[4] !== 4), cf5: cnt(s => s[4] === 0), sog: cnt(s => s[5] >= 2 && s[4] !== 4),
      hd: cnt(s => s[5] > 0 && s[4] !== 4 && isHD(s)), ppxg: xs(s => s[4] === 1),
      hits: [evSum(F.abbr, 0), evSum(home ? g.a : g.h, 0)], blocks: [evSum(F.abbr, 1), evSum(home ? g.a : g.h, 1)],
      shots: g.s.filter(s => s[5] > 0).map(s => [s[0] === side ? 1 : 0, s[1], s[2], r2(xg(s), 3), s[5], s[7], s[4], nm(s[8])]),
    };
  });
  const roll = (k, i) => { const out = []; for (let n = 0; n < list.length; n++) { const s = list.slice(Math.max(0, n - 4), n + 1); out.push(r2(sum(s, m => m[k][i]) / s.length)); } return out; };
  const n = Math.max(1, mine.length);
  const scale = (G, div) => G.map(r => r.map(v => r2(v / div, 3)));
  // seuraava ottelu
  const fut = [...sched.values()].filter(g => (g.homeTeam?.abbrev === F.abbr || g.awayTeam?.abbrev === F.abbr) && !['OFF', 'FINAL'].includes(g.gameState) && new Date(g.startTimeUTC) > NOW).sort((a, b) => new Date(a.startTimeUTC) - new Date(b.startTimeUTC))[0];
  let next = null;
  if (fut) {
    const home = fut.homeTeam.abbrev === F.abbr, oppAb = home ? fut.awayTeam.abbrev : fut.homeTeam.abbrev, opp = lg.teams.find(t => t.abbr === oppAb);
    let forecast = null;
    if (opp && row.gp && opp.gp && row.xgf != null && opp.xgf != null) {
      const us = (row.xgf / row.gp + opp.xga / opp.gp) / 2 * (home ? 1.04 : 0.96), th = (opp.xgf / opp.gp + row.xga / row.gp) / 2 * (home ? 0.96 : 1.04);
      const o = outcome(us, th); forecast = { w: r2(o.w + o.d / 2), l: r2(o.l + o.d / 2), ot: r2(o.d), src: 'Lab estimate from season xG' };
    }
    next = { date: fut.startTimeUTC, home, opp: opp?.title || oppAb, oppAbbr: oppAb, forecast, oppStyle: opp?.style || null, oppRead: opp?.read || null, oppP: opp?.p || null, watch: opp ? watch(row, opp) : [] };
  }
  const goalies = pRows.filter(p => p.team === row.title && p.g === 'G').map(p => ({ name: p.name, gp: p.gp, sv: r2(p.svpct, 3), gsax: p.gsax })).sort((a, b) => b.gp - a.gp);
  const lgN = Math.max(1, lg.teams.reduce((s, t) => s + (t.gp || 0), 0));
  return {
    team: row.title, short: F.short, abbr: F.abbr, color: F.color, league: 'NHL',
    rank: row.rank, gp: row.gp, w: row.w, l: row.l, otl: row.otl, pts: row.pts, pct: row.pct, gf: row.gf, ga: row.ga, xgf: row.xgf, xga: row.xga,
    p: row.p, style: row.style, read: row.read, div: row.div, conf: row.conf,
    trend: { xgf: roll('xg', 0), xga: roll('xg', 1), dates: list.map(m => m.date) },
    games: list, next, goalies,
    grid: { for: scale(gf, n), against: scale(ga, n), league: scale(lgGrid, lgN) },
  };
}
function onIce(games, cache, xg, r2) {
  const P = {}, T = {}, Dp = {};
  const pos = (id) => String(cache.names[id]?.[1] || '');
  let used = 0;
  for (const g of games) {
    const sh = cache.sh?.[g.id]; if (!sh) continue; used++;
    const side = g.h === H_FOCUS.abbr ? 0 : 1;
    for (const [pid, list] of Object.entries(sh)) { const p = (P[pid] ||= { id: pid, gp: 0, toi: 0, cf: 0, ca: 0, xgf: 0, xga: 0 }); p.gp++; p.toi += list.reduce((a, x) => a + Math.max(0, x[2] - x[1]), 0); }
    for (const s of g.s) {
      if (s[4] !== 0) continue;
      const per = s[6], t = s[7] - (per - 1) * 1200, us = s[0] === side, v = xg(s);
      const on = Object.entries(sh).filter(([pid, list]) => pos(pid) !== 'G' && list.some(x => x[0] === per && x[1] <= t && t <= x[2])).map(([pid]) => pid);
      if (on.length > 6) continue;
      for (const pid of on) { const p = P[pid]; if (us) { p.cf++; p.xgf += v; } else { p.ca++; p.xga += v; } }
      const fw = on.filter(id => /^[CLR]/.test(pos(id))).sort(), de = on.filter(id => pos(id) === 'D').sort();
      const bump = (M, ids) => { const k = ids.join('-'); const x = (M[k] ||= { ids, cf: 0, ca: 0, xgf: 0, xga: 0 }); if (us) { x.cf++; x.xgf += v; } else { x.ca++; x.xga += v; } };
      if (fw.length === 3) bump(T, fw);
      if (de.length === 2) bump(Dp, de);
    }
  }
  if (!used) return {};
  const nm = (id) => cache.names[id]?.[0] || id;
  const row = (x) => ({ cf: x.cf, ca: x.ca, cfp: x.cf + x.ca ? r2(x.cf / (x.cf + x.ca), 3) : null, xgf: r2(x.xgf, 2), xga: r2(x.xga, 2), xgp: x.xgf + x.xga ? r2(x.xgf / (x.xgf + x.xga), 3) : null });
  const players = Object.values(P).filter(p => pos(p.id) !== 'G' && p.gp >= 3).map(p => ({ id: `n${p.id}`, name: nm(p.id), pos: pos(p.id), gp: p.gp, toi: r2(p.toi / 60 / p.gp, 1), ...row(p) })).sort((a, b) => (b.xgp ?? 0) - (a.xgp ?? 0));
  const combos = (M, n) => Object.values(M).filter(x => x.cf + x.ca >= 15).sort((a, b) => (b.cf + b.ca) - (a.cf + a.ca)).slice(0, n).map(x => ({ names: x.ids.map(id => nm(id).split(' ').slice(-1)[0]), ev: x.cf + x.ca, ...row(x) }));
  return { onice: { games: used, players, fwd: combos(T, 6), def: combos(Dp, 4) } };
}

function watch(us, opp) {
  const P = opp.p, U = us.p, out = [];
  if (P.shotshare >= 65) out.push('They tilt the ice: count how long the Blackhawks spend stuck in their own zone, and whether the breakouts get through the neutral zone.');
  else if (P.shotshare != null && P.shotshare <= 35) out.push('They give up a lot of shots: can the Blackhawks turn the extra puck time into chances from the slot, not just shots from the point?');
  if (P.pp >= 70) out.push('Their power play is dangerous: stay out of the box, and watch how the penalty kill takes away the cross-ice pass.');
  if (P.goaltending >= 70 && out.length < 3) out.push('Their goaltending is hot: shots from the outside will not beat it, so watch for traffic and rebounds.');
  if (U.defence != null && U.defence <= 35 && out.length < 3) out.push('The Blackhawks give up a lot of chances: watch who covers the slot when the puck goes behind the net.');
  if (P.finishing >= 70 && out.length < 3) out.push('They have been finishing well above average, which rarely lasts. Watch whether their chances are actually good or the puck is just going in.');
  if (out.length < 3) out.push('Watch the first five minutes of each period: which team gets the first shot attempts tells you who is controlling the play.');
  return out.slice(0, 3);
}

// ---------- Liiga ----------
const LIIGA_FIX = { tappara: 'Tappara', hifk: 'HIFK', tps: 'TPS', hpk: 'HPK', jyp: 'JYP', kalpa: 'KalPa', karpat: 'Kärpät', lukko: 'Lukko', pelicans: 'Pelicans', saipa: 'SaiPa', assat: 'Ässät', ilves: 'Ilves', jukurit: 'Jukurit', sport: 'Sport', kookoo: 'KooKoo', kiekkoespoo: 'K-Espoo', 'k-espoo': 'K-Espoo', jokerit: 'Jokerit' };
const liigaKey = (idOrName) => normName(String(idOrName || '').split(':').pop());
const liigaTitle = (name, id) => { const raw = name || String(id || '').split(':').pop(); if (/[A-ZÄÖ]/.test(raw)) return raw; return LIIGA_FIX[normName(raw)] || raw.charAt(0).toUpperCase() + raw.slice(1); };

async function buildLiiga(ctx, season, pRows) {
  const { getJSON, track, percentile, r2 } = ctx;
  const arr = (j) => (Array.isArray(j) ? j : j?.teamStats || j?.games || j?.data || []);
  const stand = await track('Liiga standings', () => getJSON(`${LIIGA}/standings/?season=${season}`));
  const sched = arr(await track('Liiga schedule', () => getJSON(`${LIIGA}/schedule?tournament=runkosarja&season=${season}`)));
  const tStat = {};
  for (const dt of ['shots', 'powerplay', 'penalty_kill']) tStat[dt] = arr(await track(`Liiga team ${dt}`, () => getJSON(`${LIIGA}/teams/stats?seasonFrom=${season}&seasonTo=${season}&tournament=runkosarja&dataType=${dt}`)));
  const table = stand?.season || [];
  if (!table.length && !sched.length) return null;
  const T = new Map();
  for (const r of table) {
    const k = liigaKey(r.teamId) || normName(r.teamName);
    T.set(k, { title: liigaTitle(r.teamName, r.teamId), short: liigaTitle(r.teamName, r.teamId), gp: r.games, w: (r.wins || 0), otw: r.overtimeWins || 0, l: r.losses || 0, otl: r.overtimeLosses || 0, pts: r.points, gf: r.goals, ga: r.goalsAgainst, xgf: 0, xga: 0, xn: 0, ids: new Set([k, normName(r.teamName)]) });
    T.get(k).ids.forEach(i => { if (i && !T.has(i)) T.set(i, T.get(k)); });
  }
  const find = (id, name) => { for (const c of [liigaKey(id), normName(name), normName(String(name || '').split(' ')[0])]) if (c && T.has(c)) return T.get(c); return null; };
  for (const g of sched.filter(g => g.ended)) {
    const h = find(g.homeTeamId, g.homeTeamName), a = find(g.awayTeamId, g.awayTeamName);
    const xh = toNum(g.expectedHomeTeamGoals), xa = toNum(g.expectedAwayTeamGoals);
    if (!h || !a || xh == null || xa == null) continue;
    h.xgf += xh; h.xga += xa; h.xn++; a.xgf += xa; a.xga += xh; a.xn++;
  }
  const stat = (dt, t) => tStat[dt].find(r => { const c = find(r.teamId, r.teamName) || find(null, r.teamShortName); return c === t; }) || {};
  const teams = [...new Set(T.values())];
  const rows = teams.map(t => {
    const sh = stat('shots', t), pp = stat('powerplay', t), pk = stat('penalty_kill', t);
    const m = {
      shotshare: frac(sh.nonBlockedShotsForShotsAgainstPercentageEvenStrength ?? sh.nonBlockedShotsForShotsAgainstPercentage),
      chances: t.xn ? t.xgf / (t.xgf + t.xga) : null, attack: t.xn ? t.xgf / t.xn : null, defence: t.xn ? t.xga / t.xn : null,
      finishing: frac(sh.shotsPercentageEvenStrength ?? sh.shotsPercentage), goaltending: frac(sh.savePercentageEvenStrength ?? sh.savePercentage),
      pp: frac(pp.powerplayPercentage), pk: frac(pk.penaltyKillPercentage),
    };
    const pdo = pdoN(sh.pdoEvenStrength ?? sh.pdo) ?? (m.finishing != null && m.goaltending != null ? m.finishing + m.goaltending : null);
    return { title: t.title, m, pdo, out: { title: t.title, abbr: t.title.slice(0, 3).toUpperCase(), short: t.short, gp: t.gp, w: t.w, otw: t.otw, l: t.l, otl: t.otl, pts: t.pts, gf: t.gf, ga: t.ga, pct: t.gp ? r2(t.pts / (t.gp * 3), 3) : null, xgf: r2(t.xgf, 1), xga: r2(t.xga, 1), cf5: r2(m.shotshare, 3), xg5: r2(m.chances, 3), sh5: r2(m.finishing, 3), sv5: r2(m.goaltending, 3), pdo: r2(pdo, 3), pp: r2(m.pp, 3), pk: r2(m.pk, 3) } };
  });
  const lg = finishLeague('Liiga', 'Liiga', rows, { percentile, r2 }, (a, b) => (b.out.pts ?? 0) - (a.out.pts ?? 0) || (b.out.gf - b.out.ga) - (a.out.gf - a.out.ga));
  lg.hasXg = rows.some(r => r.m.attack != null); lg.xgSource = 'Liiga’s own xG';

  // pelaajat
  const ps = async (dt) => arr(await track(`Liiga players ${dt}`, () => getJSON(`${LIIGA}/players/stats/summed/${season}/${season}/runkosarja/true?dataType=${dt}`)));
  const basic = await ps('basicStats'), adv = await ps('advancedStats'), gk = await ps('basicStatsGk');
  const advBy = new Map(adv.map(r => [r.playerId, r]));
  const toiMin = (r) => { let t = toNum(r.timeOnIce); const g = r.playedGames || r.games || 0; if (t == null && toNum(r.timeOnIceAvg) != null) t = toNum(r.timeOnIceAvg) * g; if (t == null) return 0; return g && t / g < 80 ? t : t / 60; };
  const teamTitle = (r) => (find(r.teamId, r.teamName) || find(null, r.teamShortName))?.title || liigaTitle(r.teamName, r.teamId);
  let n = 0;
  for (const r of basic) {
    if (r.goalkeeper) continue;
    const toi = toiMin(r); if (toi < 100) continue;
    const a = advBy.get(r.playerId) || {};
    const role = String(r.role || '').toUpperCase();
    pRows.push({ id: `l${r.playerId}`, name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), team: teamTitle(r), lg: 'Liiga', g: /DEF|^D/.test(role) ? 'D' : 'F', gp: r.playedGames ?? r.games, toi, goals: r.goals, assists: r.assists, points: r.points, shots: r.shots, ixg: r2(toNum(r.expectedGoals), 1), hd: null, phys: null, cfpct: frac(a.corsiPercentageFor), svpct: null, gsax: null });
    n++;
  }
  for (const r of gk) {
    const toi = toiMin(r); if (toi < 200) continue;
    const xga = toNum(r.expectedGoalsAgainst ?? r.xgea);
    pRows.push({ id: `l${r.playerId}`, name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), team: teamTitle(r), lg: 'Liiga', g: 'G', gp: r.playedGames ?? r.games, toi, goals: 0, assists: r.assists || 0, points: r.points || 0, shots: null, ixg: null, svpct: frac(r.savePercentage), gsax: xga != null && r.goalsAgainst != null ? r2(xga - r.goalsAgainst, 1) : null });
    n++;
  }
  ctx.status.push({ name: `Liiga players: ${n}`, ok: n > 100 });
  return lg;
}
