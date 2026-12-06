'use strict';
// Team identity across sources. Canonical abbreviations are the NHL's own (api-web.nhle.com).
// Colors: [primary, stripe, outer?]. Lines are drawn as jersey ribbons: the primary color runs down
// the middle and the stripe color forms both outer stripes (Flyers: orange between black stripes).
// An optional third color adds an outer pair of stripes (Rangers: blue | red | white | red | blue).
// Any entry can be { dark, light } to differ by theme (Sharks: black middle on light, white on dark).

const TEAMS = {
  ANA: { name: 'Anaheim Ducks', colors: ['#F47A38', '#FFFFFF'] },
  ARI: { name: 'Arizona Coyotes', colors: ['#8C2633', '#E2D6B5'] },
  ATL: { name: 'Atlanta Thrashers', colors: ['#5C88DA', '#B5985A'] },
  BOS: { name: 'Boston Bruins', colors: ['#FFFFFF', '#FFB81C', '#111111'] },
  BUF: { name: 'Buffalo Sabres', colors: ['#003087', '#FFB81C'] },
  CAR: { name: 'Carolina Hurricanes', colors: ['#CE1126', '#A2AAAD'] },
  CBJ: { name: 'Columbus Blue Jackets', colors: ['#002654', '#A4A9AD'] },
  CGY: { name: 'Calgary Flames', colors: ['#F1BE48', '#C8102E'] },
  CHI: { name: 'Chicago Blackhawks', colors: ['#FFFFFF', '#111111', '#CF0A2C'] },
  COL: { name: 'Colorado Avalanche', colors: ['#6F263D', '#236192'] },
  DAL: { name: 'Dallas Stars', colors: ['#006847', '#8F8F8C'] },
  DET: { name: 'Detroit Red Wings', colors: ['#FFFFFF', '#CE1126'] },
  EDM: { name: 'Edmonton Oilers', colors: ['#FA6B1C', '#1F5FBF'] },
  FLA: { name: 'Florida Panthers', colors: ['#C8102E', '#B9975B'] },
  HFD: { name: 'Hartford Whalers', colors: ['#00805A', '#004C97'] },
  LAK: { name: 'Los Angeles Kings', colors: ['#111111', '#A2AAAD'] },
  MIN: { name: 'Minnesota Wild', colors: ['#154734', '#DDCBA4'] },
  MTL: { name: 'Montréal Canadiens', colors: ['#FFFFFF', '#D7182A', '#192168'] },
  NJD: { name: 'New Jersey Devils', colors: ['#CE1126', '#01796F'] },
  NSH: { name: 'Nashville Predators', colors: ['#FFB81C', '#041E42'] },
  NYI: { name: 'New York Islanders', colors: ['#00539B', '#F47D30'] },
  NYR: { name: 'New York Rangers', colors: ['#FFFFFF', '#CE1126', '#0038A8'] },
  OTT: { name: 'Ottawa Senators', colors: ['#C52032', '#111111'] },
  PHI: { name: 'Philadelphia Flyers', colors: ['#FA6B1C', '#111111'] },
  PHX: { name: 'Phoenix Coyotes', colors: ['#8C2633', '#E2D6B5'] },
  PIT: { name: 'Pittsburgh Penguins', colors: ['#FCB514', '#111111'] },
  SEA: { name: 'Seattle Kraken', colors: ['#001628', '#99D9D9'] },
  SJS: { name: 'San Jose Sharks', colors: [{ dark: '#FFFFFF', light: '#111111' }, '#00A3AD'] },
  STL: { name: 'St. Louis Blues', colors: ['#002F87', '#FCB514'] },
  TBL: { name: 'Tampa Bay Lightning', colors: ['#002868', '#FFFFFF'] },
  TOR: { name: 'Toronto Maple Leafs', colors: ['#FFFFFF', '#00205B'] },
  UTA: { name: 'Utah Mammoth', colors: ['#6CACE4', '#111111'] },
  VAN: { name: 'Vancouver Canucks', colors: ['#00205B', '#00843D'] },
  VGK: { name: 'Vegas Golden Knights', colors: ['#B4975A', '#333F42'] },
  WIN: { name: 'Winnipeg Jets (1979–96)', colors: ['#005DAA', '#E31837'] },
  WPG: { name: 'Winnipeg Jets', colors: ['#041E42', '#7BAFD4'] },
  WSH: { name: 'Washington Capitals', colors: ['#C8102E', '#2A63C4'] },
};

// Franchise lineage, so "this franchise's past seasons" follows relocations.
const FRANCHISE = { HFD: 'CAR', ATL: 'WPG', WIN: 'ARI', PHX: 'ARI' };

// Other sites' codes -> NHL codes.
const ESPN_ALIASES = { NJ: 'NJD', SJ: 'SJS', TB: 'TBL', LA: 'LAK', UTAH: 'UTA', VGS: 'VGK', WAS: 'WSH', MON: 'MTL', CLB: 'CBJ', NAS: 'NSH', PHO: 'PHX', ANH: 'ANA' };
const HR_ALIASES = { MDA: 'ANA', HAR: 'HFD', VEG: 'VGK', WSH: 'WSH', TBL: 'TBL', NJD: 'NJD', SJS: 'SJS', LAK: 'LAK' };

// Full name lookup (Hockey-Reference fallback when its row code is missing).
const NAME_TO_ABBR = Object.fromEntries(Object.entries(TEAMS).map(([a, t]) => [t.name.toLowerCase(), a]));
Object.assign(NAME_TO_ABBR, {
  'mighty ducks of anaheim': 'ANA', 'anaheim mighty ducks': 'ANA', 'montreal canadiens': 'MTL',
  'utah hockey club': 'UTA', 'winnipeg jets': 'WPG', 'phoenix coyotes': 'PHX', 'arizona coyotes': 'ARI',
});

function normEspn(code) {
  const c = String(code || '').toUpperCase();
  return ESPN_ALIASES[c] || c;
}
function normHR(code, name, seasonEndYear) {
  let c = String(code || '').toUpperCase();
  c = HR_ALIASES[c] || c;
  if (!c && name) c = NAME_TO_ABBR[name.toLowerCase()] || '';
  // Hockey-Reference uses WPG for both Jets eras; the 1990s club is WIN in NHL data.
  if (c === 'WPG' && seasonEndYear && seasonEndYear <= 1996) c = 'WIN';
  return c;
}

module.exports = { TEAMS, FRANCHISE, normEspn, normHR };
