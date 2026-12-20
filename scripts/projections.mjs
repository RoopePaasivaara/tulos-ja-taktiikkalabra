// Ennusteet: "jos pudotuspelit alkaisivat tänään" -asetelmat, loppukauden simulointi oikealla
// otteluohjelmalla, sijoitustodennäköisyydet, NHL:n draft-lotto ja joukkueiden voimaluvut
// (joita sovellus käyttää ottelukohtaisiin voittotodennäköisyyksiin).
//
// Jääkiekko: joukkueen taso = pisteprosentin ja maaliero-odotuksen (Pythagoras) yhdistelmä,
// tasoitettuna kohti keskiarvoa alkukaudesta. Ottelu: log5 + kotiedun kerroin, jatkoaika erikseen.
// Jalkapallo: hyökkäys- ja puolustusvoima tehdyistä ja päästetyistä maaleista, Poisson-jakauma.
// Otteluohjelma: NHL:n oma ohjelma, Liigan koko kauden ohjelma ja jalkapallossa kaksinkertaisen
// sarjan puuttuvat parit. Jos ohjelmaa ei saada, puuttuvat ottelut pelataan keskitasoista vastaan.

const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const r3 = (x) => Math.round(x * 1000) / 1000;

// NHL:n draft-loton ensimmäisen arvonnan todennäköisyydet (16 pudotuspelien ulkopuolelle jäänyttä, vähiten pisteitä ensin)
export const NHL_LOTTERY = [18.5, 13.5, 11.5, 9.5, 8.5, 7.5, 6.5, 6.0, 5.0, 3.5, 3.0, 2.5, 2.0, 1.5, 0.5, 0.5];
export const HOCKEY_MODEL = { home: 1.12, otNhl: 0.23, otLiiga: 0.22 };
export const FOOTBALL_MODEL = { home: 1.12, away: 0.89 };

// Pseudosatunnaisluvut siemenellä, jotta tulos ei hypi turhaan ajosta toiseen samalla datalla
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const seedOf = (rows) => rows.reduce((a, r) => (a * 31 + (r.pts || 0) * 7 + (r.gp || 0)) % 2147483647, 17);

// ---------- NHL:n draft-lotto ----------
// order = joukkueet huonoimmasta parhaaseen. Palauttaa picks[valinta] = indeksi orderissa.
function drawLottery(n, rand) {
  const w = NHL_LOTTERY.slice(0, n), winners = [];
  for (let d = 0; d < 2; d++) {
    let tot = 0; for (let i = 0; i < n; i++) if (!winners.some(x => x.i === i)) tot += w[i];
    let r = rand() * tot, i = 0;
    for (; i < n; i++) { if (winners.some(x => x.i === i)) continue; r -= w[i]; if (r <= 0) break; }
    if (i >= n) i = n - 1;
    const pos = Math.max(d, i - 10);
    winners.push({ i, pos });
    // jos voittaja ei yllä ykkösvaraukseen, se menee huonoimmalle joukkueelle
    if (d === 0 && pos > 0) { const j = [...Array(n).keys()].find(x => x !== i); winners.push({ i: j, pos: 0 }); }
  }
  const picks = new Array(n).fill(null);
  for (const x of winners) { let p = x.pos; while (picks[p] != null) p++; picks[p] = x.i; }
  let k = 0;
  for (let i = 0; i < n; i++) if (!winners.some(x => x.i === i)) { while (picks[k] != null) k++; picks[k] = i; }
  return picks;
}
export function lotteryOdds(n = 16, sims = 200000, seed = 7) {
  const rand = rng(seed), cnt = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let s = 0; s < sims; s++) drawLottery(n, rand).forEach((ti, pick) => { cnt[ti][pick]++; });
  return cnt.map(c => ({ p1: c[0] / sims, top3: (c[0] + c[1] + c[2]) / sims, mode: c.indexOf(Math.max(...c)) + 1 }));
}

// ---------- jääkiekon voimaluvut ----------
// Palauttaa voittotodennäköisyyden keskitasoista vastaan (0.5 = keskitaso).
function hockeyRatings(rows, ptsPerGame) {
  const K = 20;
  const lgPct = rows.reduce((s, r) => s + r.pts, 0) / Math.max(1, rows.reduce((s, r) => s + r.gp * ptsPerGame, 0));
  return rows.map(r => {
    if (!r.gp) return 0.5;
    const rel = 0.5 * (r.pts / (r.gp * ptsPerGame)) / (lgPct || 0.5);
    const pyth = r.gf + r.ga ? r.gf ** 2 / (r.gf ** 2 + r.ga ** 2) : 0.5;
    const raw = 0.5 * rel + 0.5 * pyth;
    return Math.max(0.15, Math.min(0.85, (raw * r.gp + 0.5 * K) / (r.gp + K)));
  });
}
// kotijoukkueen voittotodennäköisyys (jatkoajat mukaan lukien)
export function hockeyWin(a, b, home = HOCKEY_MODEL.home) {
  const o = (a / (1 - a)) / (b / (1 - b)) * home;
  return o / (1 + o);
}

// ---------- jalkapallon voimaluvut ----------
// Joukkueiden hyökkäys- ja puolustusluvut. Jos Labissa on xG-data (Understat), käytetään painotettua
// yhdistelmää: XG_W * xG + (1 - XG_W) * maalit, koska xG ennustaa tulevia maaleja paremmin kuin toteutuneet maalit.
// Luvut vedetään kohti sarjan keskiarvoa ikään kuin jokaisella olisi K keskinkertaista ottelua lisää.
export const XG_W = 0.7;
const K_SHRINK = 6;
function footballRatings(rows, xgById = null) {
  const K = K_SHRINK;
  const games = rows.reduce((s, r) => s + r.gp, 0);
  const avg = games ? rows.reduce((s, r) => s + r.gf, 0) / games : 1.35; // maaleja per joukkue per ottelu
  let used = 0;
  const r = rows.map(row => {
    let gf = row.gf || 0, ga = row.ga || 0;
    const x = xgById?.get(String(row.team?.id));
    if (x && x.gp > 0 && row.gp > 0) {
      const sc = row.gp / x.gp; // Understatin ja ESPN:n ottelumäärä voi erota yhdellä
      gf = XG_W * x.xg * sc + (1 - XG_W) * gf;
      ga = XG_W * x.xga * sc + (1 - XG_W) * ga;
      used++;
    }
    return { att: (gf + avg * K) / (((row.gp || 0) + K) * avg), def: (ga + avg * K) / (((row.gp || 0) + K) * avg), gp: row.gp || 0 };
  });
  return { avg, r, xgUsed: used };
}
// Kotietu mitataan kauden pelatuista otteluista ja vedetään kohti oletusta, kunnes otteluita on riittävästi.
function homeAdvantage(played) {
  let hg = 0, ag = 0, n = 0;
  for (const g of played || []) {
    if (g.s !== 'post') continue;
    const h = Number(g.home?.score), a = Number(g.away?.score);
    if (!Number.isFinite(h) || !Number.isFinite(a)) continue;
    hg += h; ag += a; n++;
  }
  const def = FOOTBALL_MODEL;
  if (n < 20 || hg + ag === 0) return { home: def.home, away: def.away, n, measured: false };
  const m = (hg + ag) / (2 * n), hm = hg / n / m, am = ag / n / m;
  const w = n / (n + 150);
  return { home: w * hm + (1 - w) * def.home, away: w * am + (1 - w) * def.away, n, measured: true };
}
function gauss(rand) { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const SIGMA = 0.5; // epävarmuus joukkueen todellisesta tasosta: hajonta = SIGMA / sqrt(ottelut + K)

// Yhdistää ESPN:n joukkueet Labin (Understat) joukkueisiin nimen perusteella.
const XG_ALIASES = { internazionale: 'inter', 'borussia monchengladbach': 'borussia m gladbach', '1 fc koln': 'fc cologne', 'fc koln': 'fc cologne', 'paris saint germain': 'paris saint germain', 'hamburg sv': 'hamburger sv', 'wolverhampton wanderers': 'wolverhampton wanderers', 'brighton hove albion': 'brighton', 'deportivo alaves': 'alaves', 'atletico madrid': 'atletico madrid', 'real sociedad': 'real sociedad', 'stade rennais': 'rennes', 'olympique lyonnais': 'lyon', 'olympique de marseille': 'marseille', 'as monaco': 'monaco', 'parma': 'parma calcio 1913', 'rb leipzig': 'rasenballsport leipzig' };
const GEN = new Set(['fc', 'afc', 'cf', 'ac', 'as', 'sc', 'ssc', 'vfl', 'vfb', 'tsg', 'rcd', 'de', 'club', 'calcio', 'sv', 'hellas', 'ud', 'cd', 'rc', 'ogc', 'stade', 'losc', 'us', 'acf', 'bc', '1', '1899', '1913', '05', '04', 'hotspur', 'albion', 'and']);
export const nm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export const core = (s) => nm(s).split(' ').filter(w => !GEN.has(w)).join(' ');
export function matchXgTeams(rows, labTeams) {
  const out = new Map(), taken = new Set();
  const L = (labTeams || []).map(t => ({ t, n: nm(t.title), c: core(t.title) }));
  const tryMatch = (row, test) => { const cand = L.filter(x => !taken.has(x.t.title) && test(x)); if (cand.length === 1) { out.set(String(row.team.id), cand[0].t); taken.add(cand[0].t.title); return true; } return false; };
  const pending = rows.filter(r => r.team && r.team.id != null);
  for (const pass of [
    (r) => (x) => x.n === nm(r.team.name) || x.n === nm(XG_ALIASES[nm(r.team.name)] || ''),
    (r) => (x) => x.c && x.c === core(r.team.name),
    (r) => (x) => { const a = core(r.team.name), b = x.c; return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a)); },
    (r) => (x) => { const a = core(r.team.short || ''), b = x.c; return a.length >= 4 && b.length >= 4 && (a === b || a.includes(b) || b.includes(a)); },
  ]) for (const r of pending) if (!out.has(String(r.team.id))) tryMatch(r, pass(r));
  return out;
}
function poisson(l, rand) { const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= rand(); } while (p > L && k < 15); return k - 1; }

// ---------- NHL ----------
function nhlSeeds(rows) {
  const out = {};
  for (const conf of [...new Set(rows.map(r => r.conf))].filter(Boolean)) {
    const C = rows.filter(r => r.conf === conf);
    const divs = [...new Set(C.map(r => r.div))].filter(Boolean);
    const byDiv = Object.fromEntries(divs.map(d => [d, C.filter(r => r.div === d).sort((a, b) => a._rank - b._rank)]));
    const top = divs.flatMap(d => byDiv[d].slice(0, 3));
    const wc = C.filter(r => !top.includes(r)).sort((a, b) => a._rank - b._rank).slice(0, 2);
    const winners = divs.map(d => byDiv[d][0]).sort((a, b) => a._rank - b._rank);
    out[conf] = { divs, byDiv, wc, winners };
  }
  return out;
}
const nhlTeam = (r) => ({ abbr: r.abbr, name: r.name, short: r.short || r.name, key: `h_${slug(r.name)}`, pts: r.pts, gp: r.gp });

// fixtures = [[kotiAbbr, vierasAbbr], ...] jäljellä olevat runkosarjan ottelut
export function nhlProjection(standings, { sims = 10000, games = 82, fixtures = null } = {}) {
  const rows = (standings || []).filter(r => r.abbr && r.conf && r.div).map(r => ({ ...r }));
  if (rows.length < 20) return null;
  rows.sort((a, b) => b.pts - a.pts || b.pct - a.pct || (b.rw || 0) - (a.rw || 0) || (a.confSeq || 99) - (b.confSeq || 99));
  rows.forEach((r, i) => { r._rank = i; });
  const S = nhlSeeds(rows);

  const bracket = Object.entries(S).map(([conf, s]) => {
    const [w1, w2] = s.winners;
    const dA = w1.div, dB = w2.div;
    const series = [
      { a: { ...nhlTeam(w1), seed: `${dA[0]}1` }, b: { ...nhlTeam(s.wc[1]), seed: 'WC2' } },
      { a: { ...nhlTeam(s.byDiv[dA][1]), seed: `${dA[0]}2` }, b: { ...nhlTeam(s.byDiv[dA][2]), seed: `${dA[0]}3` } },
      { a: { ...nhlTeam(w2), seed: `${dB[0]}1` }, b: { ...nhlTeam(s.wc[0]), seed: 'WC1' } },
      { a: { ...nhlTeam(s.byDiv[dB][1]), seed: `${dB[0]}2` }, b: { ...nhlTeam(s.byDiv[dB][2]), seed: `${dB[0]}3` } },
    ];
    const inPo = new Set(series.flatMap(x => [x.a.abbr, x.b.abbr]));
    const chase = rows.filter(r => r.conf === conf && !inPo.has(r.abbr)).slice(0, 3).map(r => ({ ...nhlTeam(r), back: s.wc[1].pts - r.pts }));
    return { conf, series, chase };
  });

  const N = rows.length, idx = new Map(rows.map((r, i) => [r.abbr, i]));
  const rate = hockeyRatings(rows, 2);
  // otteluohjelma: oikeat ottelut + puuttuvat keskitasoista vastaan
  const fx = [], left = rows.map(r => Math.max(0, games - r.gp));
  let usedFx = 0;
  for (const [h, a] of fixtures || []) { const i = idx.get(h), j = idx.get(a); if (i == null || j == null || !left[i] || !left[j]) continue; fx.push([i, j]); left[i]--; left[j]--; usedFx++; }
  const OT = HOCKEY_MODEL.otNhl;
  const pFx = fx.map(([i, j]) => hockeyWin(rate[i], rate[j]));
  const pGen = rate.map(x => hockeyWin(x, 0.5, 1));

  const rand = rng(seedOf(rows));
  const po = new Array(N).fill(0), ptsSum = new Array(N).fill(0), p1 = new Array(N).fill(0), top3 = new Array(N).fill(0);
  const pk = Array.from({ length: N }, () => new Array(16).fill(0));
  const pts = new Array(N);
  for (let s = 0; s < sims; s++) {
    for (let i = 0; i < N; i++) pts[i] = rows[i].pts;
    for (let k = 0; k < fx.length; k++) {
      const [i, j] = fx[k], hw = rand() < pFx[k];
      if (rand() < OT) { pts[hw ? i : j] += 2; pts[hw ? j : i] += 1; } else pts[hw ? i : j] += 2;
    }
    for (let i = 0; i < N; i++) for (let g = 0; g < left[i]; g++) { const w = rand() < pGen[i]; pts[i] += w ? 2 : rand() < OT ? 1 : 0; }
    const ord = rows.map((r, i) => ({ i, p: pts[i], tb: rand(), conf: r.conf, div: r.div })).sort((a, b) => b.p - a.p || a.tb - b.tb);
    const made = new Set();
    for (const conf of new Set(ord.map(f => f.conf))) {
      const C = ord.filter(f => f.conf === conf), top = [];
      for (const d of new Set(C.map(f => f.div))) top.push(...C.filter(f => f.div === d).slice(0, 3));
      for (const f of [...top, ...C.filter(f => !top.includes(f)).slice(0, 2)]) made.add(f.i);
    }
    for (let i = 0; i < N; i++) { ptsSum[i] += pts[i]; if (made.has(i)) po[i]++; }
    const out = ord.filter(f => !made.has(f.i)).reverse().slice(0, 16);
    const picks = drawLottery(out.length, rand);
    picks.forEach((oi, pick) => { pk[out[oi].i][pick]++; });
    p1[out[picks[0]].i]++;
    for (let k = 0; k < 3; k++) top3[out[picks[k]].i]++;
  }
  const odds = rows.map((r, i) => ({
    ...nhlTeam(r), conf: r.conf, div: r.div, po: r3(po[i] / sims), proj: Math.round(ptsSum[i] / sims), p1: r3(p1[i] / sims), top3: r3(top3[i] / sims),
    ...(po[i] < sims ? { pk: pk[i].map(c => r3(c / sims)) } : {}),
  }));

  const inPo = new Set(bracket.flatMap(b => b.series.flatMap(x => [x.a.abbr, x.b.abbr])));
  const lotto = rows.filter(r => !inPo.has(r.abbr)).reverse().slice(0, 16);
  const lo = lotteryOdds(lotto.length);
  const lottery = lotto.map((r, k) => ({ ...nhlTeam(r), seed: k + 1, first: NHL_LOTTERY[k] / 100, p1: r3(lo[k].p1), top3: r3(lo[k].top3), mode: lo[k].mode }));
  const ratings = Object.fromEntries(rows.map((r, i) => [nhlTeam(r).key, r3(rate[i])]));
  return { model: { sims, games, fixtures: usedFx, remaining: left.reduce((s, x) => s + x, 0) / 2 + usedFx }, bracket, odds, lottery, ratings };
}

// ---------- Liiga ----------
// 2026–27: sijat 1–4 suoraan puolivälieriin, 5–12 ensimmäinen kierros, 13–16 karsintasarjat, 17. putoaa.
export const LIIGA_FORMAT = { direct: 4, playoffs: 12, relegationFrom: 13, relegationTo: 16 };

// fixtures = [[kotiNimi, vierasNimi], ...] jäljellä olevat ottelut
export function liigaProjection(standings, { sims = 10000, fixtures = null } = {}) {
  const rows = (standings || []).filter(r => r.team?.name).map((r, i) => ({ ...r, _rank: r.rank || i + 1 })).sort((a, b) => a._rank - b._rank);
  if (rows.length < 10) return null;
  const n = rows.length, games = (n - 1) * 4, F = LIIGA_FORMAT;
  const team = (r, seed) => ({ name: r.team.name, key: `l_${slug(r.team.name)}`, pts: r.pts, gp: r.gp, seed });
  const at = (k) => rows[k - 1] ? team(rows[k - 1], k) : null;
  const first = [];
  for (let k = F.direct + 1, j = F.playoffs; k < j; k++, j--) first.push({ a: at(k), b: at(j) });
  const today = {
    direct: rows.slice(0, F.direct).map((r, i) => team(r, i + 1)),
    first,
    relegation: n >= F.relegationTo ? rows.slice(F.relegationFrom - 1, F.relegationTo).map((r, i) => team(r, F.relegationFrom + i)) : [],
    down: n > F.relegationTo ? rows.slice(F.relegationTo).map((r, i) => team(r, F.relegationTo + 1 + i)) : [],
  };

  const idx = new Map(rows.map((r, i) => [slug(r.team.name), i]));
  const rate = hockeyRatings(rows, 3);
  const left = rows.map(r => Math.max(0, games - r.gp)), fx = [];
  let usedFx = 0;
  for (const [h, a] of fixtures || []) { const i = idx.get(slug(h)), j = idx.get(slug(a)); if (i == null || j == null || !left[i] || !left[j]) continue; fx.push([i, j]); left[i]--; left[j]--; usedFx++; }
  const OT = HOCKEY_MODEL.otLiiga;
  const pFx = fx.map(([i, j]) => hockeyWin(rate[i], rate[j]));
  const pGen = rate.map(x => hockeyWin(x, 0.5, 1));
  const rand = rng(seedOf(rows));
  const c = { top: new Array(n).fill(0), po: new Array(n).fill(0), rel: new Array(n).fill(0), down: new Array(n).fill(0), pts: new Array(n).fill(0), first: new Array(n).fill(0) };
  const pts = new Array(n);
  const play = (i, j, pHome) => { const hw = rand() < pHome, ot = rand() < OT; if (ot) { pts[hw ? i : j] += 2; pts[hw ? j : i] += 1; } else pts[hw ? i : j] += 3; };
  for (let s = 0; s < sims; s++) {
    for (let i = 0; i < n; i++) pts[i] = rows[i].pts;
    for (let k = 0; k < fx.length; k++) play(fx[k][0], fx[k][1], pFx[k]);
    for (let i = 0; i < n; i++) for (let g = 0; g < left[i]; g++) { const w = rand() < pGen[i], ot = rand() < OT; pts[i] += w ? (ot ? 2 : 3) : (ot ? 1 : 0); }
    const fin = rows.map((r, i) => ({ i, p: pts[i], tb: rand() })).sort((a, b) => b.p - a.p || a.tb - b.tb);
    fin.forEach((f, k) => {
      const pos = k + 1;
      c.pts[f.i] += pts[f.i];
      if (pos === 1) c.first[f.i]++;
      if (pos <= F.direct) c.top[f.i]++;
      if (pos <= F.playoffs) c.po[f.i]++;
      else if (pos <= F.relegationTo) c.rel[f.i]++;
      else c.down[f.i]++;
    });
  }
  const odds = rows.map((r, i) => ({ ...team(r, r._rank), first: r3(c.first[i] / sims), top: r3(c.top[i] / sims), po: r3(c.po[i] / sims), rel: r3(c.rel[i] / sims), down: r3(c.down[i] / sims), proj: Math.round(c.pts[i] / sims) }));
  const ratings = Object.fromEntries(rows.map((r, i) => [team(r).key, r3(rate[i])]));
  return { model: { sims, games, teams: n, fixtures: usedFx }, format: F, today, odds, ratings };
}

// ---------- jalkapallo ----------
// Vyöhykkeet ESPN:n sarjataulukon merkinnöistä (esim. Champions League, Relegation, Promotion).
function zonesOf(rows) {
  const z = [];
  rows.forEach((r, i) => {
    const d = r.note?.desc; if (!d) return;
    const last = z[z.length - 1];
    if (last && last.desc === d && last.to === i) last.to = i + 1; else z.push({ desc: d, from: i + 1, to: i + 1, color: r.note.color || null });
  });
  return z;
}

// lg = sarjan avain, L = data.football.leagues[lg], played = pelatut ottelut [{home:{id}, away:{id}, s}], future = tulevat
export function footballProjection(lg, L, { sims = 10000, played = [], future = [], labTeams = null } = {}) {
  if (!L || L.cup || !L.standings?.length) return null;
  const groups = [];
  const allRows = L.standings.flatMap(g => g.rows || []);
  const xgById = labTeams?.length ? matchXgTeams(allRows, labTeams) : null;
  const R = footballRatings(allRows, xgById);
  const ids = new Set(allRows.map(r => String(r.team?.id)));
  const nowD = new Date(), seasonStart = lg === 'usa.1' ? Date.UTC(nowD.getUTCFullYear(), 0, 1) : Date.UTC(nowD.getUTCMonth() >= 6 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() - 1, 6, 1);
  const HA = homeAdvantage(played.filter(g => ids.has(String(g.home?.id)) && ids.has(String(g.away?.id)) && new Date(g.t).getTime() >= seasonStart));
  const rIdx = new Map(allRows.map((r, i) => [String(r.team.id), R.r[i]]));
  const total = L.totalGames || null;
  const pairsPlayed = new Map();
  for (const g of played) { const k = `${g.home.id}|${g.away.id}`; pairsPlayed.set(k, (pairsPlayed.get(k) || 0) + 1); }
  let usedFx = 0, anyLeft = false;

  for (const grp of L.standings) {
    const rows = (grp.rows || []).filter(r => r.team?.id).map(r => ({ ...r }));
    if (rows.length < 4) continue;
    const n = rows.length, G = total || 2 * (n - 1);
    const idx = new Map(rows.map((r, i) => [String(r.team.id), i]));
    const left = rows.map(r => Math.max(0, G - r.gp));
    if (left.some(x => x > 0)) anyLeft = true;
    const fx = [];
    // kaksinkertainen sarja: jokainen pari kerran kotona ja kerran vieraissa
    if (G === 2 * (n - 1)) {
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        if (i === j || !left[i] || !left[j]) continue;
        if (!pairsPlayed.get(`${rows[i].team.id}|${rows[j].team.id}`)) { fx.push([i, j]); left[i]--; left[j]--; }
      }
    } else {
      for (const g of future) { const i = idx.get(String(g.home.id)), j = idx.get(String(g.away.id)); if (i == null || j == null || !left[i] || !left[j]) continue; fx.push([i, j]); left[i]--; left[j]--; }
    }
    usedFx += fx.length;
    const zones = zonesOf(rows);
    const rr = rows.map(r => rIdx.get(String(r.team.id)) || { att: 1, def: 1 });
    const rand = rng(seedOf(rows) + lg.length);
    const sig = rr.map(x => SIGMA / Math.sqrt((x.gp || 0) + K_SHRINK));
    const mA = new Array(n), mD = new Array(n);
    const cnt = { first: new Array(n).fill(0), pts: new Array(n).fill(0), z: rows.map(() => new Array(zones.length).fill(0)) };
    const pts = new Array(n), gd = new Array(n), gf = new Array(n);
    for (let s = 0; s < sims; s++) {
      for (let i = 0; i < n; i++) { pts[i] = rows[i].pts; gd[i] = rows[i].gd ?? (rows[i].gf - rows[i].ga); gf[i] = rows[i].gf; }
      // joukkueiden taso arvotaan joka kaudelle erikseen, jotta epävarmuus omasta tasosta näkyy todennäköisyyksissä
      for (let i = 0; i < n; i++) { mA[i] = rr[i].att * Math.exp(sig[i] * gauss(rand) - sig[i] * sig[i] / 2); mD[i] = rr[i].def * Math.exp(sig[i] * gauss(rand) - sig[i] * sig[i] / 2); }
      for (let k = 0; k < fx.length; k++) {
        const [i, j] = fx[k], a = poisson(R.avg * HA.home * mA[i] * mD[j], rand), b = poisson(R.avg * HA.away * mA[j] * mD[i], rand);
        gd[i] += a - b; gd[j] += b - a; gf[i] += a; gf[j] += b;
        if (a > b) pts[i] += 3; else if (b > a) pts[j] += 3; else { pts[i]++; pts[j]++; }
      }
      for (let i = 0; i < n; i++) for (let g = 0; g < left[i]; g++) { const a = poisson(R.avg * mA[i], rand), b = poisson(R.avg * mD[i], rand); gd[i] += a - b; gf[i] += a; pts[i] += a > b ? 3 : a === b ? 1 : 0; }
      const ord = rows.map((r, i) => i).sort((x, y) => pts[y] - pts[x] || gd[y] - gd[x] || gf[y] - gf[x] || rand() - 0.5);
      ord.forEach((i, k) => {
        cnt.pts[i] += pts[i];
        if (k === 0) cnt.first[i]++;
        zones.forEach((z, zi) => { if (k + 1 >= z.from && k + 1 <= z.to) cnt.z[i][zi]++; });
      });
    }
    groups.push({
      name: grp.name || 'Table', zones: zones.map(({ desc, from, to, color }) => ({ desc, from, to, color })),
      odds: rows.map((r, i) => ({ key: `f_${r.team.id}`, name: r.team.name, short: r.team.short || r.team.name, rank: r.rank, pts: r.pts, gp: r.gp, proj: Math.round(cnt.pts[i] / sims), first: r3(cnt.first[i] / sims), z: cnt.z[i].map(x => r3(x / sims)) })),
    });
  }
  if (!groups.length || !anyLeft) return null;
  const ratings = Object.fromEntries(allRows.map((r, i) => [`f_${r.team.id}`, [r3(R.r[i].att), r3(R.r[i].def)]]));
  return { model: { sims, fixtures: usedFx, avg: r3(R.avg), xg: R.xgUsed, teams: allRows.length, xgW: R.xgUsed ? XG_W : 0, home: [r3(HA.home), r3(HA.away)], homeN: HA.n, homeMeasured: HA.measured, sigma: SIGMA }, groups, ratings };
}
