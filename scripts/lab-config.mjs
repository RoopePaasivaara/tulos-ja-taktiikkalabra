// Rink & Pitch Lab – asetukset / settings
// Muokkaa tätä tiedostoa, jos haluat vaihtaa suosikkijoukkueen, sarjat tai manageriaikakaudet.

// Understatin sarjatunnukset. Järjestys = järjestys sovelluksessa.
export const LAB_LEAGUES = [
  { key: 'EPL', name: 'Premier League', short: 'PL' },
  { key: 'La_liga', name: 'La Liga', short: 'La Liga' },
  { key: 'Serie_A', name: 'Serie A', short: 'Serie A' },
  { key: 'Bundesliga', name: 'Bundesliga', short: 'Bundesliga' },
  { key: 'Ligue_1', name: 'Ligue 1', short: 'Ligue 1' },
];

// Suosikkijoukkue: nimi täsmälleen kuten Understatissa
export const FOCUS = {
  team: 'Manchester United',
  league: 'EPL',
  short: 'Man United',
  abbr: 'MUN',
  color: '#DA291C',
};

// Manageriaikakaudet (aloituspäivä). Aikakausi päättyy, kun seuraava alkaa.
// Alle 6 liigaottelun jaksot (esim. lyhyet väliaikaiset) piilotetaan automaattisesti.
// Tarkista uusimmat päivämäärät ja korjaa tarvittaessa.
export const MANAGERS = [
  { name: 'Louis van Gaal', from: '2014-07-01' },
  { name: 'José Mourinho', from: '2016-05-27' },
  { name: 'Ole Gunnar Solskjær', from: '2018-12-19' },
  { name: 'Michael Carrick (interim)', from: '2021-11-21' },
  { name: 'Ralf Rangnick', from: '2021-12-03' },
  { name: 'Erik ten Hag', from: '2022-05-23' },
  { name: 'Ruud van Nistelrooy (interim)', from: '2024-10-28' },
  { name: 'Rúben Amorim', from: '2024-11-11' },
  { name: 'Darren Fletcher (interim)', from: '2026-01-05' },
  { name: 'Michael Carrick', from: '2026-01-13' },
  { name: 'Mauricio Pochettino', from: '2026-11-20' },
];

// Ensimmäinen Understat-kausi manageriaikakausille (kauden aloitusvuosi)
export const ERA_FIRST_SEASON = 2014;

// Kuinka monen tunnin välein syvädata haetaan uudelleen
export const REFRESH_HOURS = 6;

// Fantasy Premier Leaguen joukkuenimet, jotka poikkeavat Understatin nimistä
export const FPL_TEAM_ALIASES = {
  'Man Utd': 'Manchester United',
  'Man City': 'Manchester City',
  'Spurs': 'Tottenham',
  "Nott'm Forest": 'Nottingham Forest',
  'Wolves': 'Wolverhampton Wanderers',
  'Newcastle': 'Newcastle United',
  'Sheffield Utd': 'Sheffield United',
};
