// Rink & Pitch – asetukset / settings
// Muokkaa tätä tiedostoa, jos haluat lisätä tai poistaa liigoja, suosikkeja tai uutislähteitä.
// Jokainen lähde haetaan erikseen: jos yksi ei vastaa, muut toimivat silti.

export const FOOTBALL_LEAGUES = [
  // key = ESPN:n liigatunnus, games = koko kauden ottelumäärä (vauhtilaskelmiin)
  { key: 'eng.1', name: 'Premier League', short: 'PL', games: 38, priority: 1 },
  { key: 'eng.2', name: 'Championship', short: 'Champ', games: 46, priority: 2 },
  { key: 'esp.1', name: 'La Liga', short: 'La Liga', games: 38, priority: 2 },
  { key: 'ita.1', name: 'Serie A', short: 'Serie A', games: 38, priority: 2 },
  { key: 'ger.1', name: 'Bundesliga', short: 'Bundesliga', games: 34, priority: 3 },
  { key: 'fra.1', name: 'Ligue 1', short: 'Ligue 1', games: 34, priority: 3 },
  { key: 'uefa.champions', name: 'Champions League', short: 'UCL', cup: true, priority: 1 },
  { key: 'uefa.europa', name: 'Europa League', short: 'UEL', cup: true, priority: 2 },
  { key: 'uefa.europa.conf', name: 'Conference League', short: 'UECL', cup: true, priority: 3 },
  { key: 'usa.1', name: 'MLS', short: 'MLS', games: 34, priority: 3 },
];

export const FAVORITES = [
  {
    key: 'chi', name: 'Chicago Blackhawks', short: 'Blackhawks', sport: 'hockey',
    nhlAbbrev: 'CHI', color: '#CF0A2C', accent: '#000000',
    match: /blackhawks/i,
  },
  {
    key: 'mun', name: 'Manchester United', short: 'Man United', sport: 'football',
    espnId: '360', league: 'eng.1', color: '#DA291C', accent: '#FBE122',
    match: /man(chester)?\s*(utd|united)|old trafford|manu\b/i,
  },
  {
    key: 'lag', name: 'LA Galaxy', short: 'LA Galaxy', sport: 'football',
    espnId: '187', league: 'usa.1', color: '#00245D', accent: '#FFD200',
    match: /\bgalaxy\b/i,
  },
];

// Uutislähteet. sport: hockey | football | mixed (mixed = luokitellaan avainsanoilla)
// lang: en | fi
export const FEEDS = [
  // --- English, football ---
  { name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml', sport: 'football', lang: 'en' },
  { name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/football/teams/manchester-united/rss.xml', sport: 'football', lang: 'en' },
  { name: 'The Athletic', url: 'https://www.nytimes.com/athletic/rss/football/', sport: 'football', lang: 'en' },
  { name: 'The Athletic', url: 'https://www.nytimes.com/athletic/rss/premier-league/', sport: 'football', lang: 'en' },
  { name: 'The Athletic', url: 'https://www.nytimes.com/athletic/rss/football/manchester-united/', sport: 'football', lang: 'en' },
  { name: 'Sky Sports', url: 'https://www.skysports.com/rss/11095', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/rss', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/manchester-united/rss', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/championship/rss', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/serieafootball/rss', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/laligafootball/rss', sport: 'football', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/football/championsleague/rss', sport: 'football', lang: 'en' },
  { name: 'Football Italia', url: 'https://football-italia.net/feed/', sport: 'football', lang: 'en' },

  // --- English, hockey ---
  { name: 'The Athletic', url: 'https://www.nytimes.com/athletic/rss/nhl/', sport: 'hockey', lang: 'en' },
  { name: 'The Athletic', url: 'https://www.nytimes.com/athletic/rss/nhl/blackhawks/', sport: 'hockey', lang: 'en' },
  { name: 'Sportsnet', url: 'https://www.sportsnet.ca/hockey/nhl/feed/', sport: 'hockey', lang: 'en' },
  { name: 'The Guardian', url: 'https://www.theguardian.com/sport/nhl/rss', sport: 'hockey', lang: 'en' },

  // --- Suomi ---
  { name: 'Yle Urheilu', url: 'https://yle.fi/rss/t/18-189456/fi', sport: 'hockey', lang: 'fi' },
  { name: 'Yle Urheilu', url: 'https://yle.fi/rss/t/18-205598/fi', sport: 'football', lang: 'fi' },
  { name: 'Yle Urheilu', url: 'https://feeds.yle.fi/uutiset/v1/recent.rss?publisherIds=YLE_URHEILU', sport: 'mixed', lang: 'fi' },
  { name: 'Iltalehti', url: 'https://www.iltalehti.fi/rss/urheilu.xml', sport: 'mixed', lang: 'fi' },
  { name: 'Ilta-Sanomat', url: 'https://www.is.fi/rss/urheilu.xml', sport: 'mixed', lang: 'fi' },
  { name: 'Jatkoaika', url: 'https://www.jatkoaika.com/rss', sport: 'hockey', lang: 'fi' },
];

// ESPN:n uutisrajapinnat (JSON) täydentävät RSS-syötteitä
export const ESPN_NEWS = [
  { name: 'ESPN', path: 'hockey/nhl', sport: 'hockey' },
  { name: 'ESPN', path: 'soccer/eng.1', sport: 'football' },
  { name: 'ESPN', path: 'soccer/uefa.champions', sport: 'football' },
  { name: 'ESPN', path: 'soccer/esp.1', sport: 'football' },
  { name: 'ESPN', path: 'soccer/ita.1', sport: 'football' },
  { name: 'ESPN', path: 'soccer/usa.1', sport: 'football' },
];

// Avainsanat "mixed"-syötteiden luokitteluun (pienillä kirjaimilla)
export const KEYWORDS = {
  hockey: [
    'jääkiekko', 'kiekko', 'liiga', 'nhl', 'leijonat', 'naisleijonat', 'khl', 'shl', 'chl', 'stanley',
    'tappara', 'hifk', 'kärpät', 'tps', 'ilves', 'lukko', 'pelicans', 'kalpa', 'saipa', 'ässät', 'hpk',
    'jukurit', 'vaasan sport', 'jyp', 'kookoo', 'k-espoo', 'kiekko-espoo', 'jokerit',
  ],
  football: [
    'jalkapallo', 'huuhkajat', 'valioliiga', 'mestarien liiga', 'eurooppa-liiga', 'konferenssiliiga',
    'veikkausliiga', 'la liga', 'serie a', 'bundesliiga', 'bundesliga', 'manchester', 'liverpool',
    'arsenal', 'chelsea', 'barcelona', 'real madrid', 'juventus', 'ac milan', 'bayern', 'psg',
  ],
};

// Liigan runkosarjan ottelumäärä joukkuetta kohden (kausi 2026-27: 17 joukkuetta, 64 ottelua)
export const LIIGA_GAMES = 64;
