// Päättää, tehdäänkö ajastettu päivitys nyt.
//  - Käsin käynnistetty ajo tai push: aina.
//  - Yöllä 01.00–05.59 Suomen aikaa: ei koskaan (päivitys vain käsin).
//  - Jos jokin peli on käynnissä tai alkamassa 20 minuutin sisällä: kyllä (ajastin herää 10 minuutin välein).
//  - Muuten: vain jos edellisestä päivityksestä on kulunut noin kaksi tuntia.
// Kirjoittaa GITHUB_OUTPUT-tiedostoon run=true|false.
import { appendFileSync } from 'node:fs';

const IDLE_MIN = 115;           // hiljaisina aikoina päivitys noin kahden tunnin välein
const NIGHT = [1, 6];           // 01.00–05.59 Suomen aikaa
const now = new Date();
const event = process.env.GITHUB_EVENT_NAME || 'schedule';
const out = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); console.log(`${k}=${v}`); };

const hel = (d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
};
function siteBase() {
  const [owner, repo] = String(process.env.GITHUB_REPOSITORY || '').split('/');
  if (!owner || !repo) return null;
  return repo.toLowerCase() === `${owner.toLowerCase()}.github.io` ? `https://${owner.toLowerCase()}.github.io` : `https://${owner.toLowerCase()}.github.io/${repo}`;
}
async function getJSON(url) {
  const r = await fetch(`${url}?t=${Date.now()}`, { headers: { 'user-agent': 'rink-and-pitch-gate' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
function walk(o, fn, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 7) return;
  if (Array.isArray(o)) { for (const x of o) walk(x, fn, depth + 1); return; }
  if (o.lg && o.id != null && o.home && o.away && o.t) { fn(o); return; }
  for (const k in o) if (o[k] && typeof o[k] === 'object') walk(o[k], fn, depth + 1);
}

async function main() {
  const h = hel(now);
  if (event !== 'schedule') { out('run', 'true'); console.log(`Reason: ${event}`); return; }
  if (h.hour >= NIGHT[0] && h.hour < NIGHT[1]) { out('run', 'false'); console.log('Reason: night (01–06 Finnish time), manual updates only'); return; }
  const site = siteBase();
  if (!site) { out('run', 'true'); console.log('Reason: no site address'); return; }
  let data;
  try { data = await getJSON(`${site}/data.json`); } catch (e) { out('run', 'true'); console.log(`Reason: live data not readable (${e.message})`); return; }
  const games = [];
  walk(data, g => games.push(g));
  const yday = hel(new Date(now - 86400000)).date;
  for (const d of [h.date, yday]) { try { walk(await getJSON(`${site}/days/${d}.json`), g => games.push(g)); } catch { /* päivää ei ole */ } }
  const t = now.getTime();
  const live = games.filter(g => g.s === 'in');
  const soon = games.filter(g => g.s === 'pre' && Date.parse(g.t) - t < 20 * 60000 && t - Date.parse(g.t) < 4 * 3600000);
  if (live.length || soon.length) { out('run', 'true'); console.log(`Reason: ${live.length} live, ${soon.length} starting soon`); return; }
  const age = (t - Date.parse(data.generatedAt || 0)) / 60000;
  if (!(age < IDLE_MIN)) { out('run', 'true'); console.log(`Reason: no games on, last update ${Math.round(age)} min ago`); return; }
  out('run', 'false');
  console.log(`Reason: no games on, last update ${Math.round(age)} min ago (next one after ${IDLE_MIN} min)`);
}
main().catch(e => { out('run', 'true'); console.log(`Reason: gate error (${e.message})`); });
