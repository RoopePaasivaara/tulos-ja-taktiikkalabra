// Rink & Pitch – otteluiden tarkemmat tiedot (klikattava ottelunäkymä).
// Jokaisesta käynnissä olevasta, äskettäin pelatusta ja lähipäivien ottelusta kirjoitetaan
// oma tiedosto _site/games/<liiga>_<id>.json. Valmiit ottelut haetaan seuraavilla ajoilla
// julkaistulta sivustolta, joten rajapintoja kuormitetaan vain kerran ottelua kohden.
// Football: ESPN. NHL: NHL:n gamecenter (maalivideot). Liiga: liiga.fi/api/v2.

import { writeFile, mkdir } from 'node:fs/promises';
import { parsePbp, rawXg } from './lab-hockey.mjs';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const NHLW = 'https://api-web.nhle.com/v1';
const LIIGA = 'https://liiga.fi/api/v2';
const DAY = 86400000, HOUR = 3600000;

const num = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') return num(v.value ?? v.displayValue); const n = typeof v === 'number' ? v : parseFloat(String(v).replace('%', '')); return Number.isFinite(n) ? n : null; };
const txt = (v) => (v == null ? '' : typeof v === 'object' ? (v.default ?? v.displayName ?? v.fullName ?? '') : String(v));
const pname = (p) => (p ? txt(p.name) || `${txt(p.firstName)} ${txt(p.lastName)}`.trim() || txt(p.displayName) || txt(p.fullName) : '');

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

// ---------- jalkapallo (ESPN) ----------
const FB_STATS = [
  ['possessionPct', 'Possession', 'pct'], ['totalShots', 'Shots'], ['shotsOnTarget', 'Shots on target'], ['wonCorners', 'Corners'],
  ['totalPasses', 'Passes'], ['passPct', 'Pass accuracy', 'pct1'], ['totalCrosses', 'Crosses'], ['totalTackles', 'Tackles'],
  ['interceptions', 'Interceptions'], ['effectiveClearance', 'Clearances'], ['saves', 'Saves'], ['foulsCommitted', 'Fouls'],
  ['offsides', 'Offsides'], ['yellowCards', 'Yellow cards'], ['redCards', 'Red cards'],
];
function parseFootball(j, g, lg) {
  const comp = j.header?.competitions?.[0] || {};
  const cs = comp.competitors || [];
  const H = cs.find(t => t.homeAway === 'home') || {}, A = cs.find(t => t.homeAway === 'away') || {};
  const hid = String(H.team?.id ?? g.home.id ?? ''), aid = String(A.team?.id ?? g.away.id ?? '');
  const sideOf = (id) => (String(id) === hid ? 'h' : String(id) === aid ? 'a' : null);
  const st = comp.status?.type || {};
  const out = base(g, lg, 'football');
  out.status = st.detail || st.shortDetail || g.d || '';
  out.state = st.state || g.s;
  if (H.score != null) out.home.score = num(H.score); if (A.score != null) out.away.score = num(A.score);
  const gi = j.gameInfo || {};
  out.venue = gi.venue?.fullName || null; out.city = gi.venue?.address?.city || null; out.attendance = num(gi.attendance);
  out.ref = (gi.officials || []).map(o => o.displayName || o.fullName).filter(Boolean)[0] || null;

  // tapahtumat
  const ev = [];
  let sc = [0, 0];
  for (const e of j.keyEvents || []) {
    const tt = `${e.type?.type || ''} ${e.type?.text || ''}`.toLowerCase();
    const side = sideOf(e.team?.id);
    const names = (e.participants || []).map(p => p.athlete?.displayName).filter(Boolean);
    const min = e.clock?.displayValue || '';
    let kind = null;
    if (/substitution/.test(tt)) kind = 'sub';
    else if (/own.?goal/.test(tt)) kind = 'og';
    else if (/penalty/.test(tt) && /miss|saved/.test(tt)) kind = 'penmiss';
    else if (/goal|penalty.*scored/.test(tt) && !/disallow|no goal|kick/.test(tt)) kind = /penalty/.test(tt) ? 'pen' : 'goal';
    else if (/red card|second yellow/.test(tt)) kind = 'red';
    else if (/yellow/.test(tt)) kind = 'yellow';
    if (!kind || !side) continue;
    const x = { min, side, kind, main: names[0] || '', sub: '' };
    if (kind === 'sub') {
      const m = String(e.text || '').match(/\.\s*([^.]+?) replaces ([^.]+?)\.?$/);
      if (m) { x.main = m[1].trim(); x.sub = m[2].trim(); } else { x.main = names[0] || ''; x.sub = names[1] || ''; }
    }
    if (kind === 'goal' || kind === 'pen' || kind === 'og') {
      if (kind === 'goal') x.sub = names[1] || '';
      if (side === 'h') sc[0]++; else sc[1]++;
      x.score = `${sc[0]}–${sc[1]}`;
    }
    ev.push(x);
  }
  out.events = ev;

  // joukkueiden tilastot
  const box = {};
  for (const t of j.boxscore?.teams || []) { const s = sideOf(t.team?.id); if (s) box[s] = Object.fromEntries((t.statistics || []).map(x => [x.name, x.displayValue ?? x.value])); }
  if (box.h && box.a) out.stats = FB_STATS.filter(([k]) => box.h[k] != null && box.a[k] != null).map(([k, l, f]) => [l, num(box.h[k]), num(box.a[k]), f || '']);

  // kokoonpanot ja parhaat pelaajat
  const lu = {}, perf = [];
  for (const r of j.rosters || []) {
    const s = sideOf(r.team?.id) || (r.homeAway === 'home' ? 'h' : r.homeAway === 'away' ? 'a' : null);
    if (!s) continue;
    const pl = (r.roster || []).map(p => {
      const stt = Object.fromEntries((p.stats || []).map(x => [x.name, num(x.value ?? x.displayValue)]));
      const o = { no: p.jersey || '', name: p.athlete?.displayName || '', pos: p.position?.abbreviation || '', fp: num(p.formationPlace), start: !!p.starter, in: p.subbedIn === true || p.subbedIn?.didSub === true, out: p.subbedOut === true || p.subbedOut?.didSub === true, g: stt.totalGoals || 0, a: stt.goalAssists || 0, sh: stt.totalShots || 0, sot: stt.shotsOnTarget || 0, sv: stt.saves || 0, y: stt.yellowCards || 0, r: stt.redCards || 0 };
      if (o.start || o.in) perf.push({ side: s, ...o, score: o.g * 5 + o.a * 3 + o.sot * 0.8 + o.sh * 0.3 + o.sv * 0.6 });
      return o;
    });
    lu[s] = { formation: r.formation || null, start: pl.filter(p => p.start).map(p => [p.no, p.name, p.pos, p.out ? 1 : 0, p.g, p.y, p.r, p.fp]), bench: pl.filter(p => !p.start && p.in).map(p => [p.no, p.name, p.pos, 0, p.g, p.y, p.r]) };
  }
  if (lu.h || lu.a) out.lineups = lu;
  out.top = perf.sort((a, b) => b.score - a.score).slice(0, 3).filter(p => p.score > 0).map(p => ({ side: p.side, name: p.name, pos: p.pos, line: [['G', p.g], ['A', p.a], ['Shots', p.sh], ['On target', p.sot], ...(p.sv ? [['Saves', p.sv]] : [])] }));

  // ennen ottelua: muoto ja keskinäiset
  const form = {};
  for (const f of j.boxscore?.form || j.lastFiveGames || []) { const s = sideOf(f.team?.id); if (s) form[s] = (f.events || []).map(e => String(e.gameResult || '').charAt(0).toUpperCase()).filter(x => /[WDL]/.test(x)).join(''); }
  const names = { [hid]: g.home.short || g.home.name, [aid]: g.away.short || g.away.name };
  const h2h = (j.headToHeadGames || []).flatMap(x => x.events || []).map(e => {
    const hs = num(e.homeTeamScore), as = num(e.awayTeamScore);
    if (hs == null || as == null) return null;
    return { date: e.gameDate || null, h: names[String(e.homeTeamId)] || e.homeTeam?.displayName || '?', a: names[String(e.awayTeamId)] || e.awayTeam?.displayName || e.opponent?.displayName || '?', hs, as, comp: e.leagueAbbreviation || e.leagueName || '' };
  }).filter(Boolean).slice(0, 6);
  if (Object.keys(form).length || h2h.length) out.pre = { form, h2h };
  out.videos = (j.videos || []).map(v => ({ title: v.headline || v.title || 'Video', url: v.links?.web?.href || v.links?.mobile?.href || null })).filter(v => v.url).slice(0, 3);
  return out;
}

// ---------- NHL ----------
function strengthTag(s) { const x = String(s || '').toLowerCase(); return x === 'pp' ? 'PP' : x === 'sh' ? 'SH' : x === 'en' ? 'EN' : ''; }
const perLabel = (pd) => { const n = pd?.number || pd; const t = pd?.periodType; return t === 'SO' ? 'SO' : t === 'OT' || n > 3 ? (n > 4 ? `${n - 3}OT` : 'OT') : `P${n}`; };
function parseNhl(land, box, rail, g, lg) {
  const out = base(g, lg, 'hockey');
  const hAb = land?.homeTeam?.abbrev || box?.homeTeam?.abbrev, aAb = land?.awayTeam?.abbrev || box?.awayTeam?.abbrev;
  const sideOf = (ab) => (txt(ab) === hAb ? 'h' : txt(ab) === aAb ? 'a' : null);
  if (land) {
    out.venue = txt(land.venue) || null; out.city = txt(land.venueLocation) || null;
    if (land.homeTeam?.score != null) out.home.score = land.homeTeam.score; if (land.awayTeam?.score != null) out.away.score = land.awayTeam.score;
    const gs = String(land.gameState || '');
    out.state = /OFF|FINAL/.test(gs) ? 'post' : /LIVE|CRIT/.test(gs) ? 'in' : 'pre';
    const lp = land.gameOutcome?.lastPeriodType;
    out.status = out.state === 'post' ? `Final${lp && lp !== 'REG' ? `/${lp}` : ''}` : out.state === 'in' ? `${perLabel(land.periodDescriptor)} ${land.clock?.timeRemaining || ''}`.trim() : '';
    const ev = [];
    for (const p of land.summary?.scoring || []) for (const s of p.goals || []) {
      ev.push({ per: perLabel(p.periodDescriptor), min: s.timeInPeriod || '', side: sideOf(s.teamAbbrev) || (s.isHome ? 'h' : 'a'), kind: 'goal', main: pname(s), sub: (s.assists || []).map(pname).filter(Boolean).join(', '), score: `${s.homeScore ?? ''}–${s.awayScore ?? ''}`, tag: [strengthTag(s.strength), s.goalModifier && s.goalModifier !== 'none' ? String(s.goalModifier).replace(/-/g, ' ') : ''].filter(Boolean).join(' '), video: s.highlightClipSharingUrl || null });
    }
    for (const p of land.summary?.penalties || []) for (const s of p.penalties || []) {
      const who = typeof s.committedByPlayer === 'string' ? s.committedByPlayer : pname(s.committedByPlayer) || txt(s.committedByPlayer);
      ev.push({ per: perLabel(p.periodDescriptor), min: s.timeInPeriod || '', side: sideOf(s.teamAbbrev), kind: 'pen', main: who || 'Bench', sub: `${s.duration || 2} min, ${String(s.descKey || s.type || '').replace(/-/g, ' ')}` });
    }
    const pOrd = (x) => (x.per === 'SO' ? 99 : x.per.startsWith('P') ? +x.per.slice(1) : 3 + (parseInt(x.per) || 1));
    out.events = ev.filter(e => e.side).sort((a, b) => pOrd(a) - pOrd(b) || String(a.min).localeCompare(String(b.min)));
    out.top = (land.summary?.threeStars || []).map(s => ({ side: sideOf(s.teamAbbrev), name: pname(s), pos: s.position || '', line: [['G', s.goals ?? 0], ['A', s.assists ?? 0], ['Pts', s.points ?? 0]], star: s.star })).filter(s => s.name);
  }
  // tilastot
  const tgs = rail?.teamGameStats || [];
  const LBL = { sog: 'Shots on goal', faceoffWinningPctg: 'Faceoffs', powerPlay: 'Power play', powerPlayPctg: null, pim: 'Penalty minutes', hits: 'Hits', blockedShots: 'Blocked shots', giveaways: 'Giveaways', takeaways: 'Takeaways' };
  const stats = [];
  for (const s of tgs) {
    const l = LBL[s.category]; if (!l) continue;
    if (s.category === 'powerPlay') stats.push([l, String(s.homeValue), String(s.awayValue), 'text']);
    else if (s.category === 'faceoffWinningPctg') stats.push([l, num(s.homeValue) * (num(s.homeValue) <= 1 ? 100 : 1), num(s.awayValue) * (num(s.awayValue) <= 1 ? 100 : 1), 'pct']);
    else stats.push([l, num(s.homeValue), num(s.awayValue), '']);
  }
  const pb = box?.playerByGameStats;
  if (!stats.length && pb) {
    const tot = (t, k) => [...(t?.forwards || []), ...(t?.defense || [])].reduce((a, p) => a + (num(p[k]) || 0), 0);
    for (const [k, l] of [['sog', 'Shots on goal'], ['hits', 'Hits'], ['blockedShots', 'Blocked shots'], ['pim', 'Penalty minutes'], ['giveaways', 'Giveaways'], ['takeaways', 'Takeaways']]) stats.push([l, tot(pb.homeTeam, k), tot(pb.awayTeam, k), '']);
  }
  if (stats.length) out.stats = stats;
  if (pb) {
    const gk = [];
    for (const [s, t] of [['h', pb.homeTeam], ['a', pb.awayTeam]]) for (const p of t?.goalies || []) if (p.toi && p.toi !== '00:00') gk.push({ side: s, name: pname(p), sv: p.saveShotsAgainst || '', pct: num(p.savePctg), toi: p.toi });
    out.goalies = gk;
    const tsec = (t) => { const m = String(t || '').match(/(\d+):(\d+)/); return m ? +m[1] * 60 + +m[2] : 0; };
    const sk = (t, s) => [...(t?.forwards || []).map(p => [p, 'F']), ...(t?.defense || []).map(p => [p, 'D'])].map(([p, grp]) => ({ side: s, grp, no: p.sweaterNumber ?? '', name: pname(p), pos: p.position || grp, g: p.goals || 0, a: p.assists || 0, pts: p.points || 0, sog: p.sog || 0, pm: p.plusMinus || 0, toi: p.toi || '', ts: tsec(p.toi), hits: p.hits || 0, blk: p.blockedShots || 0, pim: p.pim || 0 }));
    out.skaters = { h: sk(pb.homeTeam, 'h').sort((a, b) => b.ts - a.ts), a: sk(pb.awayTeam, 'a').sort((a, b) => b.ts - a.ts) };
  }
  if (rail?.linescore?.byPeriod?.length) out.periods = rail.linescore.byPeriod.map(p => [perLabel(p.periodDescriptor), p.home, p.away]);
  const ser = rail?.seasonSeries || [];
  if (ser.length) out.pre = { h2h: ser.filter(x => x.homeTeam?.score != null && x.awayTeam?.score != null && x.id !== g._nhlId).map(x => ({ date: x.gameDate || x.startTimeUTC, h: x.homeTeam.abbrev, a: x.awayTeam.abbrev, hs: x.homeTeam.score, as: x.awayTeam.score })), series: rail.seasonSeriesWins ? `${hAb} ${rail.seasonSeriesWins.homeTeamWins ?? 0}, ${aAb} ${rail.seasonSeriesWins.awayTeamWins ?? 0}` : '' };
  return out;
}

// ---------- Liiga ----------
const LIIGA_TAG = { YV: 'PP', YV2: 'PP', AV: 'SH', AV2: 'SH', TM: 'EN', VL: 'PS', RL: 'PS', VT: '' };
function parseLiiga(j, stats, g, lg) {
  const out = base(g, lg, 'hockey');
  const G = j?.game || j || {};
  const names = {};
  for (const p of [...(j?.homeTeamPlayers || []), ...(j?.awayTeamPlayers || [])]) names[p.id] = `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim();
  const nm = (id) => names[id] || '';
  const clock = (s) => { const t = num(s) || 0; const per = Math.min(4, Math.floor(t / 1200) + 1); const r = t - (per - 1) * 1200; return [per, `${Math.floor(r / 60)}:${String(Math.floor(r % 60)).padStart(2, '0')}`]; };
  const ev = [];
  for (const [s, T] of [['h', G.homeTeam], ['a', G.awayTeam]]) {
    for (const e of T?.goalEvents || []) {
      const [per, min] = clock(e.gameTime);
      const types = (e.goalTypes || []).map(x => LIIGA_TAG[x] ?? '').filter(Boolean);
      ev.push({ t: num(e.gameTime) || 0, per: e.period > 3 || per > 3 ? 'OT' : `P${e.period || per}`, min, side: s, kind: 'goal', main: nm(e.scorerPlayerId) || pname(e.scorerPlayer), sub: (e.assistantPlayerIds || []).map(nm).filter(Boolean).join(', '), score: `${e.homeTeamScore ?? ''}–${e.awayTeamScore ?? ''}`, tag: types.join(' '), video: e.videoClipUrl || null });
    }
    for (const e of T?.penaltyEvents || []) {
      const [per, min] = clock(e.gameTime);
      ev.push({ t: num(e.gameTime) || 0, per: e.period > 3 || per > 3 ? 'OT' : `P${e.period || per}`, min, side: s, kind: 'pen', main: nm(e.playerId) || 'Bench', sub: `${e.penaltyMinutes ?? 2} min, ${String(e.penaltyFaultName || e.penaltyFaultType || '').toLowerCase()}` });
    }
  }
  out.events = ev.sort((a, b) => a.t - b.t).map(({ t, ...x }) => x);
  if (G.homeTeam?.goals != null) out.home.score = G.homeTeam.goals; if (G.awayTeam?.goals != null) out.away.score = G.awayTeam.goals;
  out.state = G.ended ? 'post' : G.started ? 'in' : out.state;
  out.venue = j?.iceRink?.name || G.iceRink?.name || null; out.city = j?.iceRink?.city || G.iceRink?.city || null; out.attendance = num(G.spectators);
  const sum = (arr, k) => (arr || []).reduce((a, p) => a + (num(p[k]) || 0), 0);
  const st = [];
  const xh = num(G.homeTeam?.expectedGoals), xa = num(G.awayTeam?.expectedGoals);
  if (xh != null && xa != null) st.push(['Expected goals (xG)', Math.round(xh * 100) / 100, Math.round(xa * 100) / 100, 'dec']);
  if (stats?.homeTeam?.length && stats?.awayTeam?.length) {
    st.push(['Shots on goal', sum(stats.homeTeam, 'shots'), sum(stats.awayTeam, 'shots'), '']);
    st.push(['Faceoffs won', sum(stats.homeTeam, 'faceOffWins'), sum(stats.awayTeam, 'faceOffWins'), '']);
    st.push(['Penalty minutes', sum(stats.homeTeam, 'penaltyMinutes'), sum(stats.awayTeam, 'penaltyMinutes'), '']);
  }
  if (G.homeTeam?.powerplayInstances != null) st.push(['Power play', `${G.homeTeam.powerplayGoals ?? 0}/${G.homeTeam.powerplayInstances}`, `${G.awayTeam.powerplayGoals ?? 0}/${G.awayTeam.powerplayInstances}`, 'text']);
  if (st.length) out.stats = st;
  const lines = (list) => {
    const ps = (list || []).filter(p => !p.removed);
    if (!ps.length) return null;
    const by = {};
    for (const p of ps) { const k = (p.goalkeeper === true || /^(G|GK|MV|GOALIE|GOALKEEPER|MAALIVAHTI)$/i.test(String(p.roleCode || p.role || ''))) ? 'G' : String(p.line ?? '–'); (by[k] ||= []).push([p.jersey ?? '', `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim(), String(p.roleCode || p.role || ''), p.captain ? 'C' : p.alternateCaptain ? 'A' : '']); }
    return by;
  };
  const lh = lines(j?.homeTeamPlayers), la = lines(j?.awayTeamPlayers);
  if (lh || la) out.liigaLines = { h: lh, a: la };
  if (Array.isArray(G.periods) && G.periods.length) out.periods = G.periods.map((p, i) => [p.index > 3 || i > 2 ? 'OT' : `P${p.index || i + 1}`, p.homeTeamGoals ?? 0, p.awayTeamGoals ?? 0]);
  return out;
}

function base(g, lg, sport) {
  const side = (t) => ({ name: t.name, short: t.short || t.name, abbr: t.abbr || null, logo: t.logo || null, score: t.score ?? null });
  return { v: 1, lg, sport, id: g.id, t: g.t, state: g.s, status: g.d || '', home: side(g.home), away: side(g.away), events: [], gen: new Date().toISOString() };
}

// ---------- pääfunktio ----------
export async function buildGameDetails({ data, outDir, fetchJSON, now = new Date(), extraGames = [] }) {
  const dir = `${outDir}/games`;
  await mkdir(dir, { recursive: true });
  const cand = new Map();
  const add = (lg, g) => {
    if (!g?.id || !g.t) return;
    const t = new Date(g.t).getTime();
    const ok = ((g.s === 'in' || g.s === 'post') && t >= now - 7 * DAY) || (g.s === 'pre' && t <= now.getTime() + 2 * DAY && t >= now - 6 * HOUR);
    if (ok) cand.set(`${lg}_${g.id}`, { lg, g });
  };
  for (const [k, L] of Object.entries(data.football?.leagues || {})) for (const g of L.games || []) add(k, g);
  for (const g of data.hockey?.nhl?.games || []) add('nhl', g);
  for (const g of data.hockey?.liiga?.games || []) add('liiga', g);
  for (const F of data.favorites || []) for (const g of [F.last, F.next]) if (g?.lg) add(g.lg, g);
  for (const g of extraGames) if (g?.lg) add(g.lg, g);

  // aiempi indeksi julkaistulta sivustolta
  const site = siteBase();
  // aiemmin rakennetut tiedot yhtenä tiedostona (yksi haku per ajo)
  let bundle = {};
  if (site) { try { bundle = await fetchJSON(`${site}/games/bundle.json`); } catch { bundle = {}; } }
  // NHL:n xG-mallin kalibrointi Labista (jos saatavilla)
  let xgC = -0.5;
  if (site) { try { const h = await fetchJSON(`${site}/lab/hockey.json`); if (typeof h?.xgC === 'number') xgC = h.xgC; } catch { /* oletus */ } }
  const sig = (z) => 1 / (1 + Math.exp(-z));

  // NHL: ESPN:n ottelutunnukset -> NHL:n omat tunnukset (päivä + joukkueen nimi)
  const nhlNeed = [...cand.values()].filter(c => c.lg === 'nhl' && !/^20\d{8}$/.test(String(c.g.id)));
  const nhlDays = [...new Set(nhlNeed.map(c => { const d = new Date(new Date(c.g.t).getTime() - 6 * HOUR); return d.toISOString().slice(0, 10); }))];
  const nhlByDay = {};
  await pool(nhlDays, 3, async (d) => { try { nhlByDay[d] = (await fetchJSON(`${NHLW}/score/${d}`)).games || []; } catch { nhlByDay[d] = []; } });
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  for (const c of nhlNeed) {
    const d = new Date(new Date(c.g.t).getTime() - 6 * HOUR).toISOString().slice(0, 10);
    const hit = (nhlByDay[d] || []).find(x => norm(c.g.home.name).endsWith(norm(txt(x.homeTeam?.name))) && norm(c.g.away.name).endsWith(norm(txt(x.awayTeam?.name))));
    c.nhlId = hit?.id || null;
  }
  for (const c of cand.values()) if (c.lg === 'nhl' && /^20\d{8}$/.test(String(c.g.id))) c.nhlId = c.g.id;

  const index = {}, nextBundle = {};
  let built = 0, reused = 0, failed = 0;
  await pool([...cand.entries()], 6, async ([key, c]) => {
    const p = bundle[key], t = new Date(c.g.t).getTime();
    const fresh = p && ((p.state === 'post' && c.g.s === 'post' && new Date(p.gen) - t > 3 * HOUR && (c.lg !== 'nhl' || p.shots)) || (p.state === 'pre' && c.g.s === 'pre' && now - new Date(p.gen) < 3 * HOUR));
    if (fresh) { await writeFile(`${dir}/${key}.json`, JSON.stringify(p)); index[key] = { s: p.state, gen: p.gen }; nextBundle[key] = p; reused++; return; }
    try {
      let d;
      if (c.lg === 'nhl') {
        if (!c.nhlId) throw new Error('no NHL id');
        c.g._nhlId = c.nhlId;
        const parts = ['landing', 'boxscore', 'right-rail', ...(c.g.s !== 'pre' ? ['play-by-play'] : [])];
        const [land, box, rail, pbp] = await Promise.all(parts.map(x => fetchJSON(`${NHLW}/gamecenter/${c.nhlId}/${x}`).catch(() => null)));
        if (!land && !box) throw new Error('no NHL data');
        d = parseNhl(land, box, rail, c.g, c.lg);
        if (pbp?.plays?.length) {
          // laukauskartta ja xG: [puoli 0=koti 1=vieras, x, y, xG, tulos 3=maali 2=torjuttu 1=ohi, sekunnit, tilanne]
          const P = parsePbp(pbp);
          const sh = (P.m?.s || []).filter(x => x[5] > 0).map(x => [x[0], x[1], x[2], x[4] === 4 ? 0 : Math.round(Math.min(0.95, sig(rawXg(x) + xgC)) * 1000) / 1000, x[5], x[7], x[4]]);
          if (sh.length) d.shots = sh;
        }
      } else if (c.lg === 'liiga') {
        const id = String(c.g.id).replace(/^L/, ''), season = data.hockey?.liiga?.season;
        if (!season) throw new Error('no Liiga season');
        const [j, s] = await Promise.all([fetchJSON(`${LIIGA}/games/${season}/${id}`), fetchJSON(`${LIIGA}/games/stats/${season}/${id}`).catch(() => null)]);
        d = parseLiiga(j, s, c.g, c.lg);
      } else {
        d = parseFootball(await fetchJSON(`${ESPN}/soccer/${c.lg}/summary?event=${c.g.id}`), c.g, c.lg);
      }
      d.state = d.state || c.g.s;
      await writeFile(`${dir}/${key}.json`, JSON.stringify(d));
      index[key] = { s: d.state, gen: d.gen }; nextBundle[key] = d;
      built++;
    } catch { failed++; }
  });
  await writeFile(`${dir}/index.json`, JSON.stringify(index));
  await writeFile(`${dir}/bundle.json`, JSON.stringify(nextBundle));
  return { built, reused, failed, total: cand.size };
}
