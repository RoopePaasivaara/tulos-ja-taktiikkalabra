// Rink & Pitch Lab – varalähde, kun Understat ei vastaa (Understat on ollut alhaalla 2.11.2026 alkaen).
// ESPN: tulokset, joukkueiden ottelutilastot (pallonhallinta, laukaukset, syötöt, taklaukset),
//       muodostelmat ja pelaajien ottelutilastot kaikista viidestä sarjasta.
// Fantasy Premier League: Optan xG ja xA Valioliigaan (pelaaja- ja ottelukohtaisesti).
// Tuottaa saman data.json-rakenteen kuin Understat-versio, merkinnällä source: 'open'.

export const ESPN_SLUG = { EPL: 'eng.1', La_liga: 'esp.1', Serie_A: 'ita.1', Bundesliga: 'ger.1', Ligue_1: 'fra.1' };
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const FPL = 'https://fantasy.premierleague.com/api';
const CACHE_VERSION = 1;

// FPL:n lyhyet nimet -> ESPN:n nimet
const FPL_TO_ESPN = {
  'Man Utd': 'Manchester United', 'Man City': 'Manchester City', Spurs: 'Tottenham Hotspur', "Nott'm Forest": 'Nottingham Forest',
  Wolves: 'Wolverhampton Wanderers', Newcastle: 'Newcastle United', Brighton: 'Brighton & Hove Albion', Bournemouth: 'AFC Bournemouth',
  'West Ham': 'West Ham United', Leeds: 'Leeds United', 'Sheffield Utd': 'Sheffield United', Luton: 'Luton Town', Ipswich: 'Ipswich Town',
  Leicester: 'Leicester City', Coventry: 'Coventry City', Norwich: 'Norwich City', Hull: 'Hull City', Stoke: 'Stoke City', Swansea: 'Swansea City',
  Cardiff: 'Cardiff City', 'West Brom': 'West Bromwich Albion', QPR: 'Queens Park Rangers', Derby: 'Derby County', Birmingham: 'Birmingham City',
};

// joukkueen ottelutilastot välimuistissa tässä järjestyksessä
const TS = ['possessionPct', 'totalShots', 'shotsOnTarget', 'wonCorners', 'foulsCommitted', 'totalPasses', 'accuratePasses', 'totalCrosses', 'totalLongBalls', 'totalTackles', 'interceptions', 'effectiveClearance'];
const TI = Object.fromEntries(TS.map((k, i) => [k, i]));

export const OPEN_AXES = [
  ['press', 'Press', 'Estimated PPDA: opponent passes per tackle, interception or foul anywhere on the pitch. Higher percentile means a harder press.'],
  ['territory', 'Possession', 'Average share of the ball.'],
  ['attack', 'Attack', 'xG per game in the Premier League, shots on target per game in the other leagues.'],
  ['quality', 'Quality', 'xG per shot in the Premier League, share of shots on target in the other leagues.'],
  ['defence', 'Defence', 'The same as Attack but conceded. Higher percentile means less allowed.'],
  ['passing', 'Passing', 'Pass completion rate.'],
  ['direct', 'Direct', 'Share of passes that are long balls.'],
  ['crosses', 'Crosses', 'Crosses per game.'],
];
const AXIS_DIR = { press: false, territory: true, attack: true, quality: true, defence: false, passing: true, direct: true, crosses: true };

const P_COLS = ['id', 'name', 'team', 'lg', 'g', 'gp', 'min', 'goals', 'npg', 'ast', 'xg', 'npxg', 'xa', 'shots', 'kp'];
const P_KEYS = ['xg90', 'xa90', 'g90', 'a90', 'shots90', 'sot90', 'acc', 'dc90'];
const P_LABELS = [
  ['xg90', 'xG per 90', 'Premier League only, Opta via FPL'],
  ['xa90', 'xA per 90', 'Premier League only, Opta via FPL'],
  ['g90', 'Goals per 90', 'all goals'],
  ['a90', 'Assists per 90', 'final passes to a goal'],
  ['shots90', 'Shots per 90', 'attempts on goal'],
  ['sot90', 'On target per 90', 'shots that test the keeper'],
  ['acc', 'Shot accuracy', 'share of shots on target'],
  ['dc90', 'Defensive actions per 90', 'Premier League only, from FPL'],
];
const TAGS = ['Gets on the end of chances', 'Shoots on sight', 'Accurate shooter', 'Creates for others', 'Wins the ball back', 'Finishing above expectation', 'Finishing below expectation', 'Regular scorer'];

// ---------- pienet apurit ----------
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const toNum = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') return toNum(v.value ?? v.displayValue); const n = typeof v === 'number' ? v : parseFloat(String(v).replace('%', '')); return Number.isFinite(n) ? n : null; };
const statObj = (list) => { const o = {}; for (const s of list || []) { const v = toNum(s.value ?? s.displayValue); if (s.name && v != null) o[s.name] = v; } return o; };
const truthy = (v) => v === true || v?.didSub === true || v === 'true';
const minuteOf = (txt) => { const m = String(txt || '').match(/(\d+)(?:'?\s*\+\s*(\d+))?/); return m ? Math.min(120, +m[1] + (m[2] ? +m[2] : 0)) : null; };
const fact = [1]; for (let i = 1; i <= 12; i++) fact[i] = fact[i - 1] * i;
const pois = (l, k) => Math.exp(-l) * l ** k / fact[k];
function outcome(lh, la) {
  let w = 0, d = 0, l = 0;
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) { const p = pois(lh, i) * pois(la, j); if (i > j) w += p; else if (i === j) d += p; else l += p; }
  const t = w + d + l; return { w: w / t, d: d / t, l: l / t };
}
const xPts = (a, b) => { const o = outcome(Math.max(0.01, a), Math.max(0.01, b)); return 3 * o.w + o.d; };
const group = (pos, place) => {
  const p = String(pos || '').toUpperCase();
  if (place === 1 || place === '1' || /^G/.test(p)) return 'GK';
  if (!p || p === 'SUB' || p === 'S') return null;
  if (/^(CD|CB|LB|RB|D|LCB|RCB|SW|LWB|RWB|WB)/.test(p) || /B(-[LR])?$/.test(p)) return 'DF';
  if (/^(F|CF|ST|LW|RW|LF|RF|SS|W)/.test(p)) return 'FW';
  return 'MF';
};

function side(c, ha) {
  const x = (c.competitors || []).find(t => t.homeAway === ha) || {};
  const tm = x.team || {};
  return { id: tm.id != null ? String(tm.id) : null, name: tm.displayName || tm.name || tm.shortDisplayName || '?', score: toNum(x.score), stats: statObj(x.statistics) };
}
function normEvent(e) {
  const c = e.competitions?.[0] || {};
  const st = (c.status || e.status || {}).type || {};
  const home = side(c, 'home'), away = side(c, 'away');
  if (!home.id || !away.id) return null;
  const off = /postpon|cancel|suspend|abandon/i.test(`${st.name || ''} ${st.detail || ''}`);
  return { id: String(e.id), date: e.date || c.date, done: !!st.completed && st.state === 'post' && !off && home.score != null && away.score != null, off, home, away, league: e.league?.slug || null };
}

// ---------- haku ----------
// Ottelulista: ensin joukkueiden otteluohjelmat (ESPN ei enää hyväksy päivämääräväliä
// sarjan tulostaululle), varalla päiväkohtaiset tulostaulut.
async function leagueEvents(ctx, slug) {
  const { getJSON, pool, SEASON, NOW } = ctx;
  const map = new Map();
  const add = (list) => { for (const e of list || []) if (e?.id != null) map.set(String(e.id), e); };
  let why = '';
  try {
    const tj = await getJSON(`${ESPN}/${slug}/teams`);
    const teams = (tj.sports?.[0]?.leagues?.[0]?.teams || []).map(t => t.team?.id).filter(Boolean);
    if (!teams.length) throw new Error('no teams');
    let fails = 0;
    await pool(teams, 4, async (id) => {
      for (const q of [`season=${SEASON}`, 'fixture=true']) {
        try { add((await getJSON(`${ESPN}/${slug}/teams/${id}/schedule?${q}`)).events); } catch { fails++; }
      }
    });
    if (fails) console.warn(`! ESPN ${slug}: ${fails} of ${teams.length * 2} team schedules failed`);
  } catch (e) { why = e.message; }
  if (!map.size) {
    console.warn(`! ESPN ${slug}: team schedules gave nothing (${why || 'empty'}), trying day by day`);
    const days = [];
    for (let t = Date.UTC(SEASON, 6, 15); t < NOW.getTime() + 45 * 864e5; t += 864e5) days.push(new Date(t));
    let fails = 0, last = null;
    await pool(days, 6, async (d) => { try { add((await getJSON(`${ESPN}/${slug}/scoreboard?dates=${ymd(d)}`)).events); } catch (e) { fails++; last = e; } });
    if (!map.size && last) throw last;
  }
  const evs = [...map.values()].map(normEvent).filter(e => e && (!e.league || !e.league.includes('.') || e.league === slug));
  return evs.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function parseSummary(j, ev) {
  const box = {};
  for (const t of j.boxscore?.teams || []) { const id = t.team?.id != null ? String(t.team.id) : null; if (id) box[id] = statObj(t.statistics); }
  const line = (sd) => { const s = { ...sd.stats, ...(box[sd.id] || {}) }; return TS.map(k => s[k] ?? null); };
  const subMin = new Map();
  for (const k of j.keyEvents || []) {
    if (!/substitut/i.test(`${k.type?.type || ''} ${k.type?.text || ''}`)) continue;
    const mn = minuteOf(k.clock?.displayValue);
    for (const p of k.participants || []) { const id = p.athlete?.id; if (id != null && mn != null) subMin.set(String(id), mn); }
  }
  const formation = {}, players = [], names = {};
  for (const r of j.rosters || []) {
    const tid = r.team?.id != null ? String(r.team.id) : (r.homeAway === 'home' ? ev.home.id : r.homeAway === 'away' ? ev.away.id : null);
    if (!tid) continue;
    if (r.formation) formation[tid] = String(r.formation);
    const s = tid === ev.home.id ? 0 : 1;
    for (const p of r.roster || []) {
      const aid = p.athlete?.id; if (aid == null) continue;
      const id = String(aid);
      const starter = !!p.starter;
      const playMin = minuteOf((p.plays || []).find(x => x.substitution)?.clock?.displayValue);
      const mn = subMin.get(id) ?? playMin;
      const out = truthy(p.subbedOut), inn = truthy(p.subbedIn);
      let mins = 0;
      if (starter) mins = mn != null && (out || subMin.has(id) || playMin != null) ? mn : out ? 70 : 90;
      else if (inn || mn != null) mins = Math.max(1, 90 - (mn ?? 70));
      if (!mins) continue;
      const st = statObj(p.stats);
      names[id] = p.athlete.displayName || p.athlete.fullName || p.athlete.shortName || '?';
      const g = group(p.position?.abbreviation, p.formationPlace);
      players.push([id, s, g, starter ? 1 : 0, mins, st.totalGoals ?? 0, st.goalAssists ?? 0, st.totalShots ?? 0, st.shotsOnTarget ?? 0]);
    }
  }
  return { cached: { d: String(ev.date).slice(0, 10), h: line(ev.home), a: line(ev.away), f: [formation[ev.home.id] || null, formation[ev.away.id] || null], p: players }, names };
}

async function fplXg(ctx, boot) {
  const { getJSON, track, pool, num } = ctx;
  const fixtures = await track('FPL fixtures', () => getJSON(`${FPL}/fixtures/`));
  if (!fixtures || !boot) return null;
  const fx = new Map(fixtures.map(f => [f.id, f]));
  const team = new Map(boot.elements.map(e => [e.id, e.team]));
  const gws = [...new Set(fixtures.filter(f => f.finished && f.event).map(f => f.event))];
  const xg = new Map();
  let ok = 0;
  await pool(gws, 3, async (gw) => {
    const live = await track(`FPL gameweek ${gw}`, () => getJSON(`${FPL}/event/${gw}/live/`));
    if (!live) return; ok++;
    for (const el of live.elements || []) {
      const val = num(el.stats?.expected_goals);
      const tm = team.get(el.id);
      const ex = (el.explain || []).map(x => ({ f: x.fixture, m: num((x.stats || []).find(s => s.identifier === 'minutes')?.value) }));
      const tot = sum(ex, x => x.m);
      for (const x of ex) {
        const f = fx.get(x.f); if (!f) continue;
        const s = f.team_h === tm ? 0 : f.team_a === tm ? 1 : -1; if (s < 0) continue;
        const share = ex.length === 1 ? 1 : tot ? x.m / tot : 0;
        const cur = xg.get(x.f) || [0, 0, 0]; cur[s] += val * share; if (x.m) cur[2]++; xg.set(x.f, cur);
      }
    }
  });
  return { fixtures, xg, gwsOk: ok, gws: gws.length };
}
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

function mapFplTeams(fplTeams, espnTeams, norm) {
  const out = new Map();
  for (const t of fplTeams) {
    const want = norm(FPL_TO_ESPN[t.name] || t.name);
    const hit = espnTeams.find(e => norm(e.name) === want)
      || espnTeams.find(e => norm(e.name).startsWith(want) || want.startsWith(norm(e.name)))
      || espnTeams.find(e => norm(e.name).split(' ').includes(want.split(' ')[0]) && want.split(' ')[0].length > 4);
    if (hit) out.set(t.id, hit);
  }
  return out;
}

// ---------- pääfunktio ----------
export async function buildOpen(ctx, prev, prevCache, boot) {
  const { track, pool, status, percentile, r2, num, norm, SEASON, NOW, LAB_LEAGUES, FOCUS, MANAGERS, ERA_FIRST_SEASON, getJSON } = ctx;
  const cache = prevCache?.v === CACHE_VERSION ? prevCache : { v: CACHE_VERSION, m: {}, names: {} };
  const L_ALL = [];
  for (const L of LAB_LEAGUES) {
    const slug = ESPN_SLUG[L.key]; if (!slug) continue;
    const events = await track(`ESPN results ${L.short}`, () => leagueEvents(ctx, slug));
    if (!events?.length) continue;
    L_ALL.push({ L, slug, events });
  }
  if (!L_ALL.length) return null;

  // ottelukohtaiset tilastot (vain uudet ottelut haetaan)
  const todo = L_ALL.flatMap(x => x.events.filter(e => e.done && !cache.m[e.id]).map(e => ({ e, slug: x.slug })));
  let got = 0, miss = 0;
  console.log(`ESPN match details: ${todo.length} new matches to fetch, ${Object.keys(cache.m).length} cached`);
  await pool(todo, 6, async ({ e, slug }) => {
    try {
      const j = await getJSON(`${ESPN}/${slug}/summary?event=${e.id}`);
      const { cached, names } = parseSummary(j, e);
      cache.m[e.id] = cached; Object.assign(cache.names, names); got++;
    } catch { miss++; }
  });
  status.push({ name: `ESPN match details: ${got} new${miss ? `, ${miss} failed` : ''}`, ok: miss <= Math.max(3, todo.length * 0.1) });
  // poistetaan välimuistista ottelut, joita ei enää ole tämän kauden listoilla
  const live = new Set(L_ALL.flatMap(x => x.events.map(e => e.id)));
  for (const id of Object.keys(cache.m)) if (!live.has(id)) delete cache.m[id];

  // FPL xG Valioliigan otteluihin
  const eplX = L_ALL.find(x => x.L.key === 'EPL');
  const xgByEvent = new Map();
  let teamMap = null;
  if (eplX && boot) {
    const fx = await fplXg(ctx, boot);
    const espnTeams = [...new Map(eplX.events.flatMap(e => [e.home, e.away]).map(s => [s.id, s])).values()];
    teamMap = mapFplTeams(boot.teams, espnTeams, norm);
    status.push({ name: `FPL teams matched to ESPN: ${teamMap.size} of ${boot.teams.length}`, ok: teamMap.size >= boot.teams.length - 1 });
    if (fx) {
      for (const f of fx.fixtures.filter(f => f.finished)) {
        const h = teamMap.get(f.team_h), a = teamMap.get(f.team_a), v = fx.xg.get(f.id);
        if (!h || !a || !v || !v[2]) continue;
        const t = new Date(f.kickoff_time).getTime();
        const ev = eplX.events.find(e => e.done && e.home.id === h.id && e.away.id === a.id && Math.abs(new Date(e.date).getTime() - t) < 3 * 864e5);
        if (ev) xgByEvent.set(ev.id, [r2(v[0]), r2(v[1])]);
      }
      status.push({ name: `FPL xG for ${xgByEvent.size} of ${eplX.events.filter(e => e.done).length} Premier League matches`, ok: xgByEvent.size > 0 });
    }
  }

  // ---------- joukkueet ----------
  const leagues = L_ALL.map(x => buildLeagueOpen(x, cache, xgByEvent, { percentile, r2 }));
  const allRows = leagues.flatMap(l => l.rows.map(r => ({ ...r, lgName: l.L.name })));
  const keys = OPEN_AXES.map(a => a[0]);
  const similar = (r) => {
    const ks0 = keys.filter(k => r.p[k] != null);
    return allRows.filter(o => o.title !== r.title).map(o => {
      const ks = ks0.filter(k => o.p[k] != null); if (ks.length < 4) return null;
      const d = Math.sqrt(sum(ks, k => (r.p[k] - o.p[k]) ** 2));
      return { team: o.title, lg: o.lgName, sim: Math.max(0, Math.round(100 * (1 - d / (Math.sqrt(ks.length) * 100)))) };
    }).filter(Boolean).sort((a, b) => b.sim - a.sim).slice(0, 3);
  };

  // ---------- pelaajat ----------
  const players = buildPlayersOpen(L_ALL, leagues, cache, boot, teamMap, ctx);

  // ---------- United ----------
  const epl = leagues.find(l => l.L.key === FOCUS.league);
  const focus = epl ? await buildFocusOpen(epl, L_ALL.find(x => x.L.key === FOCUS.league), cache, xgByEvent, prev, ctx) : null;

  const out = {
    generatedAt: NOW.toISOString(), season: SEASON, seasonLabel: `${SEASON}/${String(SEASON + 1).slice(2)}`,
    source: 'open', axes: OPEN_AXES,
    leagues: leagues.map(l => ({
      key: l.L.key, name: l.L.name, short: l.L.short, hasXg: l.hasXg,
      teams: l.rows.map(r => ({ ...r.out, p: r.p, style: r.style, read: r.read, similar: similar(r) })),
    })),
    players,
    focus,
    status,
  };
  return { out, cache, nPlayers: players.rows.length };
}

function buildLeagueOpen(x, cache, xgByEvent, { percentile, r2 }) {
  const T = new Map();
  const acc = (s) => { if (!T.has(s.id)) T.set(s.id, { id: s.id, title: s.name, gp: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, xg: 0, xga: 0, xgN: 0, xpts: 0, S: {}, N: {}, O: {}, ON: {}, ppdaP: 0, ppdaD: 0 }); return T.get(s.id); };
  for (const e of x.events.filter(e => e.done)) {
    const c = cache.m[e.id];
    const xg = xgByEvent.get(e.id);
    for (const [me, op, k] of [[e.home, e.away, 0], [e.away, e.home, 1]]) {
      const t = acc(me); t.title = me.name;
      t.gp++; t.gf += me.score; t.ga += op.score;
      if (me.score > op.score) { t.w++; t.pts += 3; } else if (me.score === op.score) { t.d++; t.pts++; } else t.l++;
      if (xg) { const a = xg[k], b = xg[1 - k]; t.xg += a; t.xga += b; t.xgN++; t.xpts += xPts(a, b); }
      const mine = c ? (k === 0 ? c.h : c.a) : TS.map(n => me.stats[n] ?? null);
      const theirs = c ? (k === 0 ? c.a : c.h) : TS.map(n => op.stats[n] ?? null);
      TS.forEach((n, i) => {
        if (mine[i] != null) { t.S[n] = (t.S[n] || 0) + mine[i]; t.N[n] = (t.N[n] || 0) + 1; }
        if (theirs[i] != null) { t.O[n] = (t.O[n] || 0) + theirs[i]; t.ON[n] = (t.ON[n] || 0) + 1; }
      });
      const da = [mine[TI.totalTackles], mine[TI.interceptions], mine[TI.foulsCommitted]];
      if (theirs[TI.totalPasses] != null && da.every(v => v != null)) { t.ppdaP += theirs[TI.totalPasses]; t.ppdaD += da[0] + da[1] + da[2]; }
    }
  }
  const teams = [...T.values()];
  const hasXg = teams.length > 0 && teams.every(t => t.gp && t.xgN >= t.gp * 0.8);
  const per = (t, n) => (t.N[n] ? t.S[n] / t.N[n] : null), perO = (t, n) => (t.ON[n] ? t.O[n] / t.ON[n] : null);
  const rows = teams.map(t => {
    const shots = per(t, 'totalShots'), sot = per(t, 'shotsOnTarget'), passes = t.S.totalPasses || 0;
    const xgpg = t.xgN ? t.xg / t.xgN : null, xgapg = t.xgN ? t.xga / t.xgN : null;
    const m = {
      press: t.ppdaD ? t.ppdaP / t.ppdaD : null,
      territory: per(t, 'possessionPct') != null ? per(t, 'possessionPct') / 100 : null,
      attack: hasXg ? xgpg : sot,
      quality: hasXg ? (shots ? xgpg / shots : null) : (shots ? sot / shots : null),
      defence: hasXg ? xgapg : perO(t, 'shotsOnTarget'),
      passing: passes && t.S.accuratePasses != null ? t.S.accuratePasses / passes : null,
      direct: passes && t.S.totalLongBalls != null ? t.S.totalLongBalls / passes : null,
      crosses: per(t, 'totalCrosses'),
    };
    const xp = hasXg && t.xgN ? t.xpts * t.gp / t.xgN : null;
    return {
      title: t.title, m, hasXg,
      out: {
        title: t.title, gp: t.gp, w: t.w, d: t.d, l: t.l, gf: t.gf, ga: t.ga, pts: t.pts, xpts: r2(xp, 1),
        xg: hasXg ? r2(t.xg, 1) : null, xga: hasXg ? r2(t.xga, 1) : null,
        ppda: r2(m.press, 1), territory: r2(m.territory, 3), poss: r2(m.territory, 3), quality: r2(m.quality, 3),
        passPct: r2(m.passing, 3), direct: r2(m.direct, 3), crosses: r2(m.crosses, 1), corners: r2(per(t, 'wonCorners'), 1),
        shots: r2(shots, 1), sot: r2(sot, 1), shotsA: r2(perO(t, 'totalShots'), 1), sotA: r2(perO(t, 'shotsOnTarget'), 1),
        tackles: r2(per(t, 'totalTackles'), 1), box: null, setpieces: null, counters: null,
      },
    };
  });
  for (const k of Object.keys(AXIS_DIR)) {
    const vals = rows.map(r => r.m[k]);
    for (const r of rows) { r.p = r.p || {}; r.p[k] = percentile(r.m[k], vals, AXIS_DIR[k]); }
  }
  for (const r of rows) { r.style = archetype(r.p); r.read = readStyle(r.title, r.p, hasXg); }
  rows.sort((a, b) => b.out.pts - a.out.pts || (b.out.gf - b.out.ga) - (a.out.gf - a.out.ga) || b.out.gf - a.out.gf);
  rows.forEach((r, i) => { r.out.rank = i + 1; r.rank = i + 1; });
  return { L: x.L, rows, hasXg };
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
const joinAnd = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
function readStyle(name, p, hasXg) {
  const STRONG = {
    press: (v) => `press harder than ${v}% of the league`, territory: () => 'keep a lot of the ball', attack: () => (hasXg ? 'create more than most' : 'test the keeper often'),
    quality: () => (hasXg ? 'work for high-quality chances' : 'get a high share of their shots on target'), defence: () => (hasXg ? 'give opponents very little' : 'let opponents test their keeper rarely'),
    passing: () => 'rarely give the ball away', direct: () => 'go long a lot', crosses: () => 'cross a lot',
  };
  const WEAK = {
    press: 'they rarely press high', territory: 'they spend a lot of time without the ball', attack: 'chance creation is a problem', quality: hasXg ? 'many of their shots are low quality' : 'many of their shots miss the target',
    defence: hasXg ? 'they concede plenty of good chances' : 'opponents get plenty of shots on target', passing: 'they give the ball away often', direct: 'they rarely go long', crosses: 'they rarely cross',
  };
  const axes = Object.entries(p).filter(([, v]) => v != null);
  const strong = axes.filter(([, v]) => v >= 70).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const weak = axes.filter(([, v]) => v <= 30).sort((a, b) => a[1] - b[1]).slice(0, 2);
  let s = strong.length ? `${name} ${joinAnd(strong.map(([k, v]) => STRONG[k](v)))}.` : `${name} sit close to the league average on most measures.`;
  if (weak.length) s += ` On the other hand, ${joinAnd(weak.map(([k]) => WEAK[k]))}.`;
  return s;
}

function buildPlayersOpen(L_ALL, leagues, cache, boot, teamMap, ctx) {
  const { percentile, r2, num, norm, status } = ctx;
  const P = new Map();
  for (const x of L_ALL) {
    for (const e of x.events.filter(e => e.done)) {
      const c = cache.m[e.id]; if (!c) continue;
      for (const [id, s, g, starter, mins, goals, ast, shots, sot] of c.p) {
        const key = `${x.L.key}:${id}`;
        if (!P.has(key)) P.set(key, { id, name: cache.names[id] || '?', lg: x.L.key, pos: {}, gp: 0, starts: 0, min: 0, goals: 0, ast: 0, shots: 0, sot: 0, last: '' });
        const p = P.get(key);
        const tm = s === 0 ? e.home : e.away;
        if (e.date >= p.last) { p.last = e.date; p.team = tm.name; }
        if (g) p.pos[g] = (p.pos[g] || 0) + (starter ? 3 : 1);
        p.gp++; p.starts += starter; p.min += mins; p.goals += goals; p.ast += ast; p.shots += shots; p.sot += sot;
      }
    }
  }
  const all = [...P.values()].map(p => ({ ...p, g: Object.entries(p.pos).sort((a, b) => b[1] - a[1])[0]?.[0] || 'MF' }));
  // FPL: minuutit, xG, xA ja puolustustoimet Valioliigan pelaajille
  if (boot && teamMap) {
    const epl = all.filter(p => p.lg === 'EPL');
    let matched = 0;
    for (const e of boot.elements) {
      const tn = teamMap.get(e.team)?.name; if (!tn) continue;
      const cands = epl.filter(p => p.team === tn);
      const full = norm(`${e.first_name} ${e.second_name}`), last = norm(e.second_name).split(' ').pop(), web = norm(e.web_name), fi = norm(e.first_name)[0];
      const hit = cands.find(p => norm(p.name) === full)
        || cands.find(p => { const n = norm(p.name); return n.split(' ').includes(last) && n[0] === fi; })
        || cands.find(p => norm(p.name) === web)
        || cands.find(p => norm(p.name).split(' ').pop() === web)
        || cands.find(p => { const n = norm(p.name).split(' '); return n.includes(last) && cands.filter(q => norm(q.name).split(' ').includes(last)).length === 1; });
      if (!hit || hit.fpl) continue;
      hit.fpl = { min: num(e.minutes), xg: r2(num(e.expected_goals)), xa: r2(num(e.expected_assists)), dc: num(e.defensive_contribution) };
      if (hit.fpl.min) hit.min = hit.fpl.min;
      hit.g = ['GK', 'DF', 'MF', 'FW'][e.element_type - 1] || hit.g;
      matched++;
    }
    status.push({ name: `FPL players matched to ESPN: ${matched}`, ok: matched > 100 });
  }
  const list = all.filter(p => p.min >= 270);
  for (const p of list) {
    const per = (v) => (v * 90) / p.min;
    p.xg = p.fpl ? p.fpl.xg : null; p.xa = p.fpl ? p.fpl.xa : null;
    p.m = {
      xg90: p.fpl ? per(p.fpl.xg) : null, xa90: p.fpl ? per(p.fpl.xa) : null,
      g90: per(p.goals), a90: per(p.ast), shots90: per(p.shots), sot90: per(p.sot),
      acc: p.shots >= 10 ? p.sot / p.shots : null, dc90: p.fpl && p.fpl.min >= 90 ? per(p.fpl.dc) : null,
    };
  }
  const dir = { xg90: true, xa90: true, g90: true, a90: true, shots90: true, sot90: true, acc: true, dc90: true };
  for (const grp of ['GK', 'DF', 'MF', 'FW']) {
    const pool_ = list.filter(p => p.g === grp && p.min >= 450);
    for (const k of P_KEYS) {
      const vals = pool_.map(p => p.m[k]);
      for (const p of list.filter(x => x.g === grp)) { p.p = p.p || {}; p.p[k] = percentile(p.m[k], vals, dir[k]); }
    }
  }
  for (const p of list) {
    const t = [], Q = p.p || {};
    if (Q.xg90 >= 80) t.push('Gets on the end of chances');
    if (Q.g90 >= 85 && p.goals >= 4) t.push('Regular scorer');
    if (Q.shots90 >= 85) t.push('Shoots on sight');
    if (Q.acc >= 80 && p.shots >= 15) t.push('Accurate shooter');
    if (Q.xa90 >= 80 || Q.a90 >= 85) t.push('Creates for others');
    if (Q.dc90 >= 80) t.push('Wins the ball back');
    if (p.xg != null) { const d = p.goals - p.xg; if (d >= 3) t.push('Finishing above expectation'); if (d <= -3) t.push('Finishing below expectation'); }
    p.tags = t.slice(0, 4);
    for (const k of Object.keys(p.m)) p.m[k] = r2(p.m[k], k === 'acc' ? 3 : 2);
    p.npg = p.goals; p.npxg = p.xg; p.kp = null;
  }
  return {
    cols: P_COLS, keys: P_KEYS, labels: P_LABELS, tags: TAGS,
    rows: list.map(p => [
      ...P_COLS.map(c => p[c] ?? null),
      P_KEYS.map(k => p.m[k] ?? null),
      P_KEYS.map(k => p.p?.[k] ?? null),
      p.tags.map(t => TAGS.indexOf(t)),
      p.fpl ? [p.fpl.xg, p.fpl.xa, p.fpl.dc, p.fpl.min] : null,
    ]),
  };
}

async function buildFocusOpen(epl, x, cache, xgByEvent, prev, ctx) {
  const { FOCUS, MANAGERS, ERA_FIRST_SEASON, SEASON, NOW, r2, num, norm, track, getJSON, status } = ctx;
  const row = epl.rows.find(r => r.title === FOCUS.team) || epl.rows.find(r => norm(r.title) === norm(FOCUS.team));
  if (!row) { status.push({ name: `Focus team ${FOCUS.team} not found`, ok: false }); return null; }
  const isUs = (s) => s.name === row.title;
  const teamId = (x.events.find(e => isUs(e.home)) || {}).home?.id || (x.events.find(e => isUs(e.away)) || {}).away?.id;
  const ours = x.events.filter(e => e.done && (isUs(e.home) || isUs(e.away)));
  const pair = (c, home, n) => { if (!c) return null; const a = home ? c.h : c.a, b = home ? c.a : c.h; const v = [a[TI[n]], b[TI[n]]]; return v.every(z => z != null) ? v : null; };
  const matches = ours.map(e => {
    const home = isUs(e.home), me = home ? e.home : e.away, op = home ? e.away : e.home;
    const c = cache.m[e.id], xg = xgByEvent.get(e.id);
    const ppda = (my) => { if (!c) return null; const A = home === my ? c.h : c.a, B = home === my ? c.a : c.h; const da = [A[TI.totalTackles], A[TI.interceptions], A[TI.foulsCommitted]]; if (B[TI.totalPasses] == null || da.some(v => v == null)) return null; const d = da[0] + da[1] + da[2]; return d > 0 ? r2(B[TI.totalPasses] / d, 1) : null; };
    const passes = pair(c, home, 'accuratePasses'), tot = pair(c, home, 'totalPasses');
    return {
      id: e.id, date: String(e.date).slice(0, 10), home, opp: op.name, gf: me.score, ga: op.score,
      xg: xg ? xg[home ? 0 : 1] : null, xga: xg ? xg[home ? 1 : 0] : null,
      ppda: ppda(true), ppdaOpp: ppda(false), deep: null, deepOpp: null, shots: null,
      shape: c?.f?.[home ? 0 : 1] || null, oppShape: c?.f?.[home ? 1 : 0] || null,
      stats: c ? {
        poss: pair(c, home, 'possessionPct'), shots: pair(c, home, 'totalShots'), sot: pair(c, home, 'shotsOnTarget'),
        passes, passPct: passes && tot && tot[0] && tot[1] ? [passes[0] / tot[0], passes[1] / tot[1]].map(v => r2(v, 3)) : null,
        crosses: pair(c, home, 'totalCrosses'), corners: pair(c, home, 'wonCorners'), tackles: pair(c, home, 'totalTackles'),
      } : null,
    };
  });
  const withXg = matches.filter(m => m.xg != null);
  const roll = (k) => withXg.map((_, i) => { const s = withXg.slice(Math.max(0, i - 4), i + 1); return r2(sum(s, m => m[k]) / s.length); });
  const trend = { xg: roll('xg'), xga: roll('xga'), dates: withXg.map(m => m.date) };

  // muodostelmat
  const shapes = new Map();
  for (const m of matches.filter(m => m.shape)) {
    const s = shapes.get(m.shape) || { shape: m.shape, games: 0, pts: 0, gf: 0, ga: 0, xg: 0, xga: 0, xn: 0 };
    s.games++; s.gf += m.gf; s.ga += m.ga; s.pts += m.gf > m.ga ? 3 : m.gf === m.ga ? 1 : 0;
    if (m.xg != null) { s.xg += m.xg; s.xga += m.xga; s.xn++; }
    shapes.set(m.shape, s);
  }
  const formations = [...shapes.values()].sort((a, b) => b.games - a.games).map(s => ({ shape: s.shape, games: s.games, ppg: r2(s.pts / s.games), gf: r2(s.gf / s.games), ga: r2(s.ga / s.games), xg: s.xn ? r2(s.xg / s.xn) : null, xga: s.xn ? r2(s.xga / s.xn) : null }));

  // seuraava ottelu
  const nextE = x.events.filter(e => !e.done && !e.off && new Date(e.date) > NOW && (isUs(e.home) || isUs(e.away)))[0];
  let next = null;
  if (nextE) {
    const home = isUs(nextE.home), oppTitle = home ? nextE.away.name : nextE.home.name;
    const opp = epl.rows.find(r => r.title === oppTitle);
    let forecast = null;
    if (epl.hasXg && opp && row.out.xg != null && opp.out.xg != null) {
      const us = (row.out.xg / row.out.gp + opp.out.xga / opp.out.gp) / 2 * (home ? 1.08 : 0.93);
      const th = (opp.out.xg / opp.out.gp + row.out.xga / row.out.gp) / 2 * (home ? 0.93 : 1.08);
      const o = outcome(us, th); forecast = { w: r2(o.w), d: r2(o.d), l: r2(o.l), src: 'Lab estimate from season xG' };
    }
    next = { date: nextE.date, home, opp: oppTitle, forecast, oppStyle: opp?.style || null, oppRead: opp?.read || null, oppP: opp?.p || null, watch: opp ? watchOpen(row, opp, FOCUS.short) : [] };
  }

  // manageriaikakaudet: aiemmat kaudet ESPN:n otteluohjelmasta (maalit), tämä kausi xG:n kanssa
  const prevSeasons = new Map((prev?.focus?.eras?.seasons || []).filter(s => s.src === 'espn').map(s => [s.season, s]));
  const seasons = [];
  for (let y = ERA_FIRST_SEASON; y < SEASON; y++) {
    let s = prevSeasons.get(y);
    if (!s && teamId) {
      const j = await track(`ESPN ${FOCUS.short} ${y}/${String(y + 1).slice(2)}`, () => getJSON(`${ESPN}/eng.1/teams/${teamId}/schedule?season=${y}`));
      if (j) {
        const ms = (j.events || []).map(normEvent).filter(e => e && e.done && (!e.league || !e.league.includes('.') || e.league === 'eng.1')).map(e => {
          const home = e.home.id === String(teamId);
          return [String(e.date).slice(0, 10), null, null, home ? e.home.score : e.away.score, home ? e.away.score : e.home.score];
        });
        if (ms.length) s = { season: y, src: 'espn', matches: ms };
      }
    }
    if (s) seasons.push(s);
  }
  seasons.push({ season: SEASON, src: 'espn', matches: matches.map(m => [m.date, m.xg, m.xga, m.gf, m.ga]) });
  const allM = seasons.flatMap(s => s.matches).sort((a, b) => a[0].localeCompare(b[0]));
  const mgrs = MANAGERS.slice().sort((a, b) => a.from.localeCompare(b.from));
  const list = [];
  for (let i = 0; i < mgrs.length; i++) {
    const from = mgrs[i].from, to = mgrs[i + 1]?.from || '9999';
    const ms = allM.filter(m => m[0] >= from && m[0] < to);
    if (ms.length < 6) continue;
    const pts = sum(ms, m => (m[3] > m[4] ? 3 : m[3] === m[4] ? 1 : 0));
    const xs = ms.filter(m => m[1] != null);
    list.push({ name: mgrs[i].name, from: ms[0][0], to: ms[ms.length - 1][0], games: ms.length, gf: r2(sum(ms, m => m[3]) / ms.length), ga: r2(sum(ms, m => m[4]) / ms.length), xg: xs.length >= ms.length * 0.8 ? r2(sum(xs, m => m[1]) / xs.length) : null, xga: xs.length >= ms.length * 0.8 ? r2(sum(xs, m => m[2]) / xs.length) : null, ppg: r2(pts / ms.length) });
  }

  return {
    team: row.title, short: FOCUS.short, abbr: FOCUS.abbr, color: FOCUS.color, league: FOCUS.league,
    rank: row.rank, gp: row.out.gp, pts: row.out.pts, xpts: row.out.xpts, gf: row.out.gf, ga: row.out.ga,
    record: `${row.out.w}-${row.out.d}-${row.out.l}`, p: row.p, style: row.style, read: row.read,
    trend, matches, formations, gameState: null, next, eras: { list, seasons },
  };
}

function watchOpen(us, opp, short) {
  const P = opp.p, U = us.p, out = [];
  if (P.press >= 65) out.push(`They press high: does ${short} build short from the keeper or go long over the press?`);
  else if (P.press != null && P.press <= 35) out.push(`They sit off and let ${short} have the ball: watch how ${short} break down a settled block, through the middle or with crosses.`);
  if (P.direct >= 70) out.push(`They go long more than most: watch who wins the first header and who picks up the second ball.`);
  if (P.crosses >= 70 && out.length < 3) out.push(`They cross a lot: watch how ${short}’s full-backs stop the crosses and who guards the near post.`);
  if (U.defence != null && U.defence <= 40 && out.length < 3) out.push(`${short} concede a lot of good chances: watch the space behind the full-backs or wing-backs.`);
  if (P.territory >= 65 && out.length < 3) out.push(`They like to keep the ball: can ${short}’s press force them long?`);
  if (out.length < 3) out.push(`Count how many of ${short}’s shots come from inside the box. The good teams get most of theirs there.`);
  return out.slice(0, 3);
}
