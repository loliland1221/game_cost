import type { Offer, OfferFormat, SourceId } from './types.ts';

export const STORE_NAMES: Record<SourceId, string> = {
  plati: 'Plati.Market',
  ggsel: 'GGSel',
  steambuy: 'Steambuy',
  kupikod: 'Kupikod',
  steam: 'Steam',
};

export const STORE_SITES: Record<SourceId, string> = {
  plati: 'https://plati.market/',
  ggsel: 'https://ggsel.net/',
  steambuy: 'https://steambuy.com/',
  kupikod: 'https://kupikod.com/',
  steam: 'https://store.steampowered.com/?l=russian',
};

/** Lowercase, ё → е, collapse whitespace. Keeps punctuation for phrase checks. */
export function normalizeText(value: string): string {
  return value
    .replace(/[™®©]/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercase, only letters/digits separated by single spaces. */
export function looseText(value: string): string {
  return normalizeText(value)
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/^[\s|•·]+|[\s|•·]+$/g, '').trim();
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'для', 'и', 'в', 'на', 'со', 'по', 'из']);

/** Phrases that mean the same game in Russian and English. First item is the canonical form. */
const ALIAS_GROUPS: string[][] = [
  ['gta', 'grand theft auto'],
  ['the witcher', 'ведьмак', 'witcher'],
  ['cyberpunk', 'киберпанк'],
  ['elden ring', 'элден ринг'],
  ['skyrim', 'скайрим'],
  ['fallout', 'фоллаут'],
  ['resident evil', 'резидент ивил'],
  ['god of war', 'бог войны'],
  ['mortal kombat', 'мортал комбат'],
  ['battlefield', 'батлфилд'],
  ['call of duty', 'кол оф дьюти'],
  ['spider-man', 'spiderman', 'человек паук'],
  ['hogwarts legacy', 'хогвартс наследие'],
  ["baldur's gate", 'baldurs gate', 'балдурс гейт'],
  ['atomic heart', 'атомное сердце', 'атомик харт'],
  ['dying light', 'даинг лайт', 'умирающий свет'],
  ['euro truck simulator', 'евро трек симулятор'],
  ['counter-strike', 'контра страйк'],
  ['need for speed', 'нид фор спид'],
  ['age of empires', 'эпоха империй'],
  ['civilization', 'цивилизация'],
  ['star wars', 'звездные войны'],
  ['harry potter', 'гарри поттер'],
];

const ROMAN_TO_ARABIC: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
  xiii: '13',
  xiv: '14',
  xv: '15',
  xvi: '16',
  xvii: '17',
  xviii: '18',
  xix: '19',
  xx: '20',
};
const ARABIC_TO_ROMAN: Record<string, string> = Object.fromEntries(
  Object.entries(ROMAN_TO_ARABIC).map(([roman, arabic]) => [arabic, roman]),
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsPhrase(haystack: string, phrase: string): boolean {
  return new RegExp(`(^| )${escapeRegExp(phrase)}( |$)`).test(haystack);
}

/**
 * Alternate spellings for the same search. Used as a fallback when a store
 * does not understand the original query (for example "GTA V" → "Grand Theft Auto V").
 */
export function queryVariants(query: string): string[] {
  const base = looseText(query);
  if (!base) return [];
  const variants: string[] = [];
  const add = (value: string) => {
    const v = value.replace(/\s+/g, ' ').trim();
    if (v && v !== base && !variants.includes(v)) variants.push(v);
  };

  for (const group of ALIAS_GROUPS) {
    const phrases = group.map(looseText);
    for (const phrase of phrases) {
      if (!containsPhrase(base, phrase)) continue;
      for (const other of phrases) {
        if (other === phrase || containsPhrase(base, other)) continue;
        let replaced = base.replace(new RegExp(`(^| )${escapeRegExp(phrase)}( |$)`), `$1${other}$2`);
        if (phrases.includes('gta') && other === 'grand theft auto') {
          replaced = replaced.replace(/(^| )5( |$)/g, '$1v$2');
        }
        add(replaced);
      }
    }
  }

  return variants.slice(0, 4);
}

function tokenizeLoose(value: string): string[] {
  return looseText(value).split(' ').filter(Boolean);
}

function queryTokens(query: string): string[] {
  return tokenizeLoose(query).filter((token) => {
    if (STOP_WORDS.has(token)) return false;
    if (token.length === 1 && !/[0-9vx]/.test(token)) return false;
    return true;
  });
}

interface ParsedTitle {
  loose: string;
  tokens: Set<string>;
}

function parseTitle(title: string): ParsedTitle {
  const loose = looseText(title);
  const rawTokens = loose ? loose.split(' ') : [];
  const tokens = new Set<string>();
  for (const token of rawTokens) {
    tokens.add(token);
    const roman = ARABIC_TO_ROMAN[token];
    if (roman) tokens.add(roman);
    const arabic = ROMAN_TO_ARABIC[token];
    if (arabic) tokens.add(arabic);
  }
  return { loose, tokens };
}

function aliasMatch(title: ParsedTitle, token: string): boolean {
  for (const group of ALIAS_GROUPS) {
    const phrases = group.map(looseText);
    const related = phrases.filter((phrase) => phrase === token || phrase.split(' ').includes(token));
    if (related.length === 0) continue;
    for (const phrase of phrases) {
      if (phrase === token) continue;
      if (phrase.includes(' ')) {
        if (containsPhrase(title.loose, phrase)) return true;
      } else if (title.tokens.has(phrase)) {
        return true;
      }
    }
  }
  return false;
}

export interface MatchResult {
  matched: boolean;
  /** Higher is better. Exact phrase and exact title matches win. */
  score: number;
  exactTitle: boolean;
  exactPhrase: boolean;
}

/** Checks that every meaningful word of the query is present in the title (or its Russian/English alias). */
export function matchTitle(title: string, query: string): MatchResult {
  const parsed = parseTitle(title);
  const queryLoose = looseText(query);
  const tokens = queryTokens(query);
  const exactTitle = parsed.loose === queryLoose;
  const exactPhrase = queryLoose.length > 0 && containsPhrase(parsed.loose, queryLoose);

  if (tokens.length === 0) {
    return { matched: exactPhrase, score: exactPhrase ? 100 : 0, exactTitle, exactPhrase };
  }

  let matchedCount = 0;
  let aliasCount = 0;
  for (const token of tokens) {
    if (parsed.tokens.has(token)) {
      matchedCount += 1;
    } else if (aliasMatch(parsed, token)) {
      matchedCount += 1;
      aliasCount += 1;
    }
  }

  const matched = matchedCount === tokens.length;
  const score = (exactTitle ? 1000 : 0) + (exactPhrase ? 200 : 0) + matchedCount * 12 - aliasCount * 2 - Math.max(0, parsed.loose.length - queryLoose.length) * 0.01;
  return { matched, score, exactTitle, exactPhrase };
}

// ---------------------------------------------------------------------------
// Format classification: only keys, Steam gifts and the official Steam store.
// Accounts, rentals, offline activations and top-ups are rejected.
// ---------------------------------------------------------------------------

const ACCOUNT_RE =
  /(аккаунт|акаунт|\baccount\b|аренд|\brent\b|офлайн|оффлайн|\boffline\b|\bonline\b|онлайн|(^|[^a-zа-я0-9])п[23]([^a-zа-я0-9]|$)|(^|[^a-zа-я0-9])p[23]([^a-zа-я0-9]|$)|общий доступ|семейн|\bfamily\b|вход|логин|\blogin\b|пароль|\bpassword\b|(^|[^a-zа-я])pass([^a-zа-я]|$)|твич|\btwitch\b|дропс|наград|\bскин|предмет|пополн|кошел|баланс|\bwallet\b|top-?up|подписк|subscription|gift\s*card|гифт-?карт|подарочн\w*\s+карт|сертификат|ваучер|\bvoucher\b|смен\w*\s+регион|измен\w*\s+регион|region\s*change|steam\s*guard|без\s*guard|no\s*guard|geforce\s*now|\bgfn\b|на ваш аккаунт|на аккаунт|с активацией|услуг\w*\s+активац|активируем|подарком\s*\/\s*вход|друг\w*\s+аккаунт)/i;

const NON_GAME_RE =
  /(gamepack|music\s*pack|саундтрек|soundtrack|(^|[^a-z])ost([^a-z]|$)|артбук|art\s*book|(^|[^a-z])map([^a-z]|$)|(^|[^a-zа-я])карта([^a-zа-я]|$)|прохождени|боевой пропуск|battle\s*pass|friend'?s?\s*pass|wallpaper|обои|tv\s*pass|твич|twitch|дропс|наград|(^|[^a-z])dlc\s*pack|закрыт\w*\s+тест|тест\s+игр|playtest|бета-?тест|(^|[^a-z])beta([^a-z]|$)|redkit|toolkit|(^|[^a-z])editor([^a-z]|$)|редактор|benchmark|(^|[^a-z])demo([^a-z]|$)|демо-?верси|(^|[^a-z])sdk([^a-z]|$)|dedicated\s+server|выделенн\w*\s+сервер)/i;

/** Products that are never a full game: upgrades, currency packs and starters. */
const HARD_NON_GAME_DLC_RE =
  /((^|[^a-z])upgrad(e|es|ed|ing)?([^a-z]|$)|(^|[^a-zа-я])апгрейд([^a-zа-я]|$)|стартов\w*\s+набор|starter\s*pack|shark\s*(cash\s*)?card|megalodon|bull\s*shark|whale\s*shark|criminal\s+enterprise|(^|[^a-z])v-?bucks([^a-z]|$)|(^|[^a-z])robux([^a-z]|$)|(^|[^a-z])bloodpoints?([^a-z]|$)|auric\s+cells?)/i;

/** Explicit add-on wording in a listing title. */
const DLC_WORD_RE =
  /((^|[^a-z])dlc([^a-z]|$)|(^|[^a-zа-я])длс([^a-zа-я]|$)|дополнени|расширени|(^|[^a-z])expansion([^a-z]|$)|(^|[^a-z])add-?ons?([^a-z]|$)|(^|[^a-zа-я])аддон([^a-zа-я]|$)|season\s*pass|сезонн\w*\s+(пропуск|абонемент)|сюжетн\w*\s+пак)/i;

/**
 * Add-on packs, kits, bundles and passes. These words are ignored when they are
 * part of the search itself (for example "The Jackbox Party Pack").
 */
const SOFT_DLC_KEYWORD_RE =
  /(^|[^a-zа-я])(packs?|kits?|stuff|bundles?|sets?|pass(?:es)?|chapters?|radios?|charms?|cosmetics?|набор(?:а|ы|ов)?|комплект(?:а|ы|ов)?|пак(?:а|и|ов)?|амулет(?:а|ы|ов)?|скин(?:а|ы|ов)?)(?=$|[^a-zа-я])/gi;

const FULL_EDITION_RE =
  /(полное\s+издание|complete\s+edition|ultimate|goty|game\s+of\s+the\s+year|gold\s+edition|deluxe\s+edition|premium\s+edition|definitive\s+edition|legendary\s+edition|special\s+edition|standard\s+edition|essentials\s+edition|anniversary\s+edition|director'?s\s+cut|remastered|enhanced|бонусн\w*\s+издани|издание\s+с\s+дополнениями|shadow\s+of\s+the\s+erdtree\s+edition)/i;

/** Known story expansions and DLC packs that are often listed without the word "DLC". */
const DLC_NAME_RE =
  /(phantom\s+liberty|призрачная\s+свобода|hearts\s+of\s+stone|каменные\s+сердца|blood\s+and\s+wine|кровь\s+и\s+вино|shadow\s+of\s+the\s+erdtree|tarnished\s+pack|dark\s+arts|separate\s+ways|dawn\s+of\s+ragnarok|sultans\s+ascend|dynasties\s+of\s+the\s+east|knights\s+of\s+cross\s+and\s+rose|yue\s+fei'?s\s+legacy|raiders\s+of\s+the\s+north|shadows\s+of\s+change|forge\s+of\s+the\s+chaos\s+dwarfs|champions\s+of\s+chaos|omens\s+of\s+destruction|the\s+ringed\s+city|ashes\s+of\s+ariandel|blood\s+for\s+the\s+blood\s+god|the\s+last\s+khans|lords\s+of\s+the\s+west|dawn\s+of\s+the\s+dukes)/i;

/** Standalone spin-offs: excluded for the base game, but findable when searched by name. */
const SPINOFF_RE = /(night\s*reign|it\s+takes\s+another\s+two|hooked\s+on)/i;

const ETS2_TITLE_RE = /(euro\s+truck\s+simulator\s*2|ets\s*2|евро\s*трек\s*симулятор\s*2)/i;
const ETS2_DLC_RE =
  /(going\s+east|scandinavia|vive\s+la\s+france|(^|[^a-z])italia([^a-z]|$)|beyond\s+the\s+baltic\s+sea|road\s+to\s+the\s+black\s+sea|(^|[^a-z])iberia([^a-z]|$)|heart\s+of\s+russia|west\s+balkans|nordic\s+horizons|special\s+transport|window\s+flags|cabin\s+accessories|wheel\s+tuning|paint\s+jobs?)/i;

const CITIES_TITLE_RE = /cities[:\s]+skylines/i;
const CITIES_DLC_RE =
  /(after\s+dark|snowfall|natural\s+disasters|mass\s+transit|green\s+cities|parklife|industries|campus|sunset\s+harbor|airports|plazas?\s*(&|and)?\s*promenades|financial\s+districts|hotels?\s*(&|and)?\s*retreats|concerts|beach\s+properties|mountain\s+village|relaxation\s+station|on\s+air)/i;

/**
 * The Sims base games have no subtitle, so every extra meaningful word in a
 * title like "The Sims 4 Dine Out" or "The Sims 4 Мужская мода" is a DLC name.
 */
function isSimsDlcTitle(t: string): boolean {
  const loose = looseText(t);
  const match = /(^| )(?:the sims|sims) (\d+)( |$)/.exec(loose);
  if (!match) return false;
  let rest = ` ${loose} `;
  rest = rest.replace(/(^| )(?:the sims|sims) \d+( |$)/g, ' ');
  const noise = new Set([
    'the', 'ea', 'app', 'origin', 'steam', 'epic', 'games', 'xbox', 'pc', 'ps4', 'ps5', 'playstation', 'switch',
    'ключ', 'key', 'gift', 'гифт', 'подарок', 'авто', 'автодоставка', 'доставка', 'мгновенно', 'регион', 'мир',
    'ru', 'en', 'рф', 'снг', 'kz', 'ua', 'tr', 'eu', 'global', 'все', 'страны', 'весь',
    'издание', 'edition', 'deluxe', 'digital', 'standard', 'base', 'game', 'базовая', 'игра', 'полное', 'complete',
    'ultimate', 'premium', 'party', 'лицензия', 'электронный', 'цифровой', 'активации', 'platform', 'region', 'free',
    'и', 'в', 'на', 'для', 'с', 'со', 'по', 'из', 'all', 'dlc', 'дополнения', 'дополнений',
  ]);
  const left = rest.split(' ').filter((token) => token && !noise.has(token));
  return left.length > 0;
}

/**
 * Games whose base edition has no subtitle while DLC listings add arbitrary
 * subtitles ("Dead by Daylight - Ash vs Evil Dead", "Destiny 2: Shadowkeep").
 * For these bases only the game itself, full editions and seller noise pass.
 */
const BASE_ONLY_RULES: string[][] = [
  'dead by daylight',
  'destiny 2',
  'cities skylines',
  'euro truck simulator 2',
  'ets 2',
  'евро трек симулятор 2',
  'total war warhammer iii',
  'total war warhammer 3',
  'total war warhammer ii',
  'total war warhammer 2',
  'total war warhammer',
  'hearts of iron iv',
  'hearts of iron 4',
  'crusader kings iii',
  'crusader kings 3',
  'europa universalis iv',
  'europa universalis 4',
  'victoria 3',
  'stellaris',
  'train sim world 5',
  'train sim world 4',
  'train sim world 3',
  'train sim world 2',
  'train sim world',
  'train simulator classic',
  'train simulator 2021',
  'train simulator 2020',
  'train simulator',
  'american truck simulator',
  'dead cells',
  'borderlands 3',
  'risk of rain 2',
  'the division 2',
  'final fantasy xiv online',
  'final fantasy xiv',
  'final fantasy 14 online',
  'final fantasy 14',
  'resident evil 4',
  'age of empires iv',
  'age of empires 4',
  'age of empires ii',
  'age of empires 2',
  'sid meier\'s civilization vi',
  'civilization vi',
  'civilization 6',
  'dark souls iii',
  'dark souls 3',
  'fallout 4',
  'the elder scrolls v skyrim',
  'tes v skyrim',
  'skyrim',
  'the witcher 3',
  'witcher 3',
  'ведьмак 3',
  'assassin\'s creed valhalla',
  'farming simulator 22',
  'farming simulator 25',
  'farming simulator 19',
]
  .map((phrase) => looseText(phrase).split(' '))
  .sort((a, b) => b.length - a.length);

const BASE_ONLY_NOISE = new Set(
  looseText(
    [
      'the a an of and for with plus to in on at from tm',
      'steam стим gift гифт подарок подарка подарки подарков подарочный подарочная подарочное ключ ключа ключи ключей ключик ключом key keys code код',
      'pc пк xbox one series x s playstation ps4 ps5 psn switch nintendo ea app origin epic games rockstar social club battle net gog uplay ubisoft',
      'global region free row регион региона регионы регионов мир world worldwide ru russia рф россия снг cis kz kazakhstan ua ukraine украина by belarus беларусь рб tr turkey турция eu europe европа европы asia азия usa сша',
      'все весь вся любые любой страны страна выбор выбора',
      'auto авто автовыдача автовыдачи автодоставка автодоставки доставка доставки выдача выдачи отправка отправки моментальная моментально мгновенная мгновенно мгновенный instant fast quickly быстро 24 7',
      'official официальный лицензия лицензии лицензионный цифровой цифровая электронный электронная активация активации версия версии',
      'edition editon издание издания изданий digital deluxe premium ultimate complete полное goty game year gold enhanced legacy remastered remaster обновленное hd classic classics standard special collector collectors коллекционное definitive anniversary legendary director directors cut extended расширенное base базовая игра starter essentials',
      'story mode сюжетный режим',
      'tamriel unlimited realm reborn console galaxy',
      'elder scrolls tes v skyrim wild hunt дикая охота fallout vr remake 2023 2005 2020 2016 sid meier meiers anthology platinum trilogy трилогия ed',
      'русский язык русская озвучка language russian russian_language',
      'ру рб укр ук кз каз беларусь by',
      'best sale new новинка хиты популярный топ',
      'мин минут минуты',
      'com net org china китай кнр индия india япония japan корея korea',
      'гарантия гарантией проверенный продавец магазин отзывы рейтинг онлайн чат поддержка всегда выгодно скидка акция',
    ].join(' '),
  ).split(' '),
);

const BASE_ALIASES: Record<string, string[]> = Object.fromEntries(
  Object.entries({
    'the witcher 3': ['ведьмак 3'],
    'witcher 3': ['ведьмак 3'],
    'ведьмак 3': ['the witcher 3', 'witcher 3'],
    'skyrim': ['скайрим'],
    'the elder scrolls v skyrim': ['скайрим'],
    'tes v skyrim': ['скайрим'],
    'civilization vi': ['цивилизация 6', 'цивилизация vi', 'civilization 6'],
    'civilization 6': ['цивилизация 6', 'цивилизация vi', 'civilization vi'],
    "sid meier's civilization vi": ['цивилизация 6', 'цивилизация vi'],
    'age of empires iv': ['эпоха империй 4', 'эпоха империй iv'],
    'age of empires 4': ['эпоха империй 4', 'эпоха империй iv'],
    'age of empires ii': ['эпоха империй 2', 'эпоха империй ii', 'age of empires 2'],
    'age of empires 2': ['эпоха империй 2', 'эпоха империй ii', 'age of empires ii'],
    "assassin's creed valhalla": ['assassins creed valhalla'],
    'resident evil 4': ['обитель зла 4'],
  }).map(([key, aliases]) => [looseText(key), aliases]),
);

function tokensEquivalent(a: string, b: string): boolean {
  return a === b || ROMAN_TO_ARABIC[a] === b || ROMAN_TO_ARABIC[b] === a;
}

function findTokenSequence(tokens: string[], sequence: string[]): number {
  for (let i = 0; i + sequence.length <= tokens.length; i += 1) {
    let matches = true;
    for (let j = 0; j < sequence.length; j += 1) {
      if (!tokensEquivalent(tokens[i + j], sequence[j])) {
        matches = false;
        break;
      }
    }
    if (matches) return i;
  }
  return -1;
}

function hasExtraWordsForBaseOnlyTitle(title: string, query: string): boolean {
  const titleTokens = looseText(title).split(' ').filter(Boolean);
  const queryTokensList = looseText(query).split(' ').filter(Boolean);
  const queryTokens = new Set(queryTokensList);

  // Apply the strict check only when the search itself asks for one of these bases.
  const activeBase = BASE_ONLY_RULES.find((baseTokens) => findTokenSequence(queryTokensList, baseTokens) >= 0);
  if (!activeBase) return false;

  let activeLength = activeBase.length;
  let startIndex = findTokenSequence(titleTokens, activeBase);
  if (startIndex < 0) {
    const aliases = BASE_ALIASES[looseText(activeBase.join(' '))] ?? [];
    for (const alias of aliases) {
      const aliasTokens = looseText(alias).split(' ').filter(Boolean);
      const aliasIndex = findTokenSequence(titleTokens, aliasTokens);
      if (aliasIndex >= 0) {
        startIndex = aliasIndex;
        activeLength = aliasTokens.length;
        break;
      }
    }
  }
  if (startIndex < 0) return true;

  for (let i = 0; i < titleTokens.length; i += 1) {
    if (i >= startIndex && i < startIndex + activeLength) continue;
    const token = titleTokens[i];
    if (STOP_WORDS.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    if (queryTokens.has(token)) continue;
    if (queryTokensList.some((queryToken) => tokensEquivalent(token, queryToken))) continue;
    if (BASE_ONLY_NOISE.has(token)) continue;
    return true;
  }
  return false;
}

function stemSoftKeyword(value: string): string {
  const lower = value.toLowerCase();
  if (/^[a-z]+$/.test(lower)) {
    if (lower === 'passes') return 'pass';
    return lower.replace(/s$/, '');
  }
  return lower.replace(/(?:ов|ы|и|а|я|ю)$/u, '');
}

function hasSoftDlcKeyword(title: string, query: string): boolean {
  const queryStems = new Set(tokenizeLoose(query).map(stemSoftKeyword));
  SOFT_DLC_KEYWORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SOFT_DLC_KEYWORD_RE.exec(title)) !== null) {
    const keyword = match[2];
    if (!queryStems.has(stemSoftKeyword(keyword))) return true;
  }
  return false;
}

/** True when the title is a standalone spin-off that the user did not ask for. */
export function isUnqueriedSpinoff(title: string, query: string): boolean {
  const spinoff = SPINOFF_RE.exec(normalizeText(title));
  if (!spinoff) return false;
  const phrase = looseText(spinoff[0]);
  return !containsPhrase(looseText(query), phrase);
}

/**
 * True when the listing is a DLC, add-on, expansion, currency pack or another
 * non-base product. Only standalone games and full game editions pass.
 */
export function isExcludedDlcOrSpinOff(title: string, query: string): boolean {
  const t = normalizeText(title);
  const qLoose = looseText(query);

  if (HARD_NON_GAME_DLC_RE.test(t)) return true;

  const hasSpinoff = SPINOFF_RE.test(t);
  if (hasSpinoff && isUnqueriedSpinoff(title, query)) return true;
  const spinoffQueried = hasSpinoff;

  // Checked before full-edition markers: "Destiny 2: The Witch Queen Deluxe
  // Edition" is still an expansion, while "Destiny 2: Legendary Edition" passes
  // because edition words are part of the allowed noise list.
  if (!spinoffQueried && hasExtraWordsForBaseOnlyTitle(t, query)) return true;

  const isFullEdition = FULL_EDITION_RE.test(t);
  if (isFullEdition) return false;

  if (DLC_WORD_RE.test(t)) return true;
  if (DLC_NAME_RE.test(t)) return true;
  if (ETS2_TITLE_RE.test(t) && ETS2_DLC_RE.test(t)) return true;
  if (CITIES_TITLE_RE.test(t) && CITIES_DLC_RE.test(t)) return true;
  if (isSimsDlcTitle(t)) return true;
  if (hasSoftDlcKeyword(t, qLoose)) return true;
  return false;
}

/**
 * True when the listing is an add-on: DLC, expansion, season pass or another
 * extra for a game. Base games, full editions and non-game goods (currency
 * packs, upgrades) return false.
 */
export function isDlcListing(title: string, query: string): boolean {
  const t = normalizeText(title);
  const qLoose = looseText(query);

  if (HARD_NON_GAME_DLC_RE.test(t)) return false;
  if (isUnqueriedSpinoff(title, query)) return false;

  if (FULL_EDITION_RE.test(t)) return false;
  // "Edition choice" listings are base game purchases that also offer DLC variants.
  if (/(выбор\s+издани|издани\w*\s+на\s+выбор)/i.test(t)) return false;

  if (DLC_WORD_RE.test(t)) return true;

  const dlcName = DLC_NAME_RE.exec(t);
  if (dlcName) {
    const before = t.slice(0, dlcName.index);
    const after = t.slice(dlcName.index + dlcName[0].length);
    // "Game + DLC" and "Game & DLC" combos are game bundles, not a standalone add-on.
    if (/(\+|&)\s*$/.test(before) || /^\s*(\+|&)/.test(after)) return false;
    // "Standard | DLC" listings let the buyer pick the base game or the add-on.
    if (/(standard|базов\w*|обычн\w*)\s*[|/]\s*$/.test(before)) return false;
    return true;
  }
  if (ETS2_TITLE_RE.test(t) && ETS2_DLC_RE.test(t)) return true;
  if (CITIES_TITLE_RE.test(t) && CITIES_DLC_RE.test(t)) return true;
  if (isSimsDlcTitle(t)) return true;
  if (hasExtraWordsForBaseOnlyTitle(t, query)) return true;
  if (hasSoftDlcKeyword(t, qLoose)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Region filter: only offers that work on a Russian account (Steam RU/CIS/world).
// ---------------------------------------------------------------------------

const RU_TOKEN = '(?:рф|ру|росси[а-я]*|russia|rus|ru)';
const NEGATIVE_RU_RE = new RegExp(
  `(без|кроме|исключ[а-я]*|without|except|excluding)\\s*[^.;|]{0,12}?(?<![a-zа-я0-9])${RU_TOKEN}(?![a-zа-я0-9])`,
  'i',
);
const NEGATIVE_RU_SHORT_RE = new RegExp(
  `(?:(?:не|no|not)\\s+(?:[^.;|]{0,15}?\\s)?(?:для|for|в|in|на)\\s*[^.;|]{0,12}?|(?:не|no|not)\\s+)(?<![a-zа-я0-9])${RU_TOKEN}(?![a-zа-я0-9])`,
  'i',
);
const NEGATIVE_RU_AFTER_RE = new RegExp(
  `(?<![a-zа-я0-9])${RU_TOKEN}(?![a-zа-я0-9])[^.;|]{0,20}(не\\s+(?:для|доступн|активир|работает|поддержива|продается|купить)|запрещ\w*)`,
  'i',
);
const POSITIVE_RU_RE = new RegExp(
  `(?<![a-zа-я0-9])(${RU_TOKEN}|мир|world|worldwide|global|region\\s*free|все\\s+страны|весь\\s+мир|любой\\s+регион|выбор\\s+региона|регионы|снг|cis)(?![a-zа-я0-9])`,
  'i',
);
const FOREIGN_REGION_RE =
  /(украин|укр(?![a-zа-я])|(?<![a-zа-я0-9])(ua|uk)(?![a-zа-я0-9])|европ|(?<![a-zа-я0-9])eu(?![a-zа-я0-9])|казахстан|(?<![a-zа-я0-9])kz(?![a-zа-я0-9])|турци|(?<![a-zа-я0-9])tr(?![a-zа-я0-9])|сша|(?<![a-zа-я0-9])usa(?![a-zа-я0-9])|ази[яи]|(?<![a-zа-я0-9])asia(?![a-zа-я0-9])|инди[яи]|(?<![a-zа-я0-9])india(?![a-zа-я0-9])|польш|(?<![a-zа-я0-9])pl(?![a-zа-я0-9])|аргентин|(?<![a-zа-я0-9])arg(?![a-zа-я0-9])|япони|(?<![a-zа-я0-9])jp(?![a-zа-я0-9])|китай|(?<![a-zа-я0-9])cn(?![a-zа-я0-9])|бразил|мексик|латви|литв|эстони|беларус)/i;

/** True when the listing says it cannot be activated in Russia or is locked to another region. */
export function isRegionUnavailableInRu(title: string): boolean {
  const t = normalizeText(title);
  if (NEGATIVE_RU_RE.test(t) || NEGATIVE_RU_SHORT_RE.test(t) || NEGATIVE_RU_AFTER_RE.test(t)) return true;
  if (FOREIGN_REGION_RE.test(t) && !POSITIVE_RU_RE.test(t)) return true;
  return false;
}

const STEAM_GIFT_RE =
  /((steam|стим)[^.;|]{0,24}(gift|гифт|подар)|(gift|гифт|подар[^.;|]{0,16})[^.;|]{0,8}(steam|стим)|steam\s*autogift|автогифт)/i;
const KEY_RE = /(ключ|ключик|(^|[^a-z])key([^a-z]|$)|cd-?key|cdkey|код\s+активации)/i;

export interface FormatHint {
  /** The store itself guarantees the item is a gift (for example GGSel content type 48). */
  trustedGift?: boolean;
  /** The store itself guarantees the item is a key. */
  trustedKey?: boolean;
  /** Platform reported by the store, not taken from the title. */
  platform?: string | null;
}

export interface FormatInfo {
  format: OfferFormat;
  formatLabel: string;
  platform: string;
}

function normalizePlatform(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value || /^(другое|other|unknown|нет|n\/a)$/i.test(value)) return null;
  if (/^steam$/i.test(value)) return 'Steam';
  if (/^gog/i.test(value)) return 'GOG';
  if (/^xbox/i.test(value)) return 'Xbox';
  if (/^playstation|^ps[345]?$/i.test(value)) return 'PlayStation';
  if (/^nintendo|^switch/i.test(value)) return 'Nintendo';
  if (/^epic/i.test(value)) return 'Epic Games';
  if (/^ea|origin/i.test(value)) return 'EA app';
  if (/^rockstar/i.test(value)) return 'Rockstar';
  if (/battle\.?net/i.test(value)) return 'Battle.net';
  if (/^pc$|^пк$/i.test(value)) return 'PC';
  return value.length <= 18 ? value : null;
}

export function detectPlatform(title: string): string | null {
  const t = normalizeText(title);
  if (/(steam|стим)/.test(t)) return 'Steam';
  if (/(^|[^a-z])gog([^a-z]|$)/.test(t)) return 'GOG';
  if (/xbox/.test(t)) return 'Xbox';
  if (/playstation|(^|[^a-z])(ps[345]|psn)([^a-z]|$)/.test(t)) return 'PlayStation';
  if (/nintendo|(^|[^a-z])switch([^a-z]|$)/.test(t)) return 'Nintendo';
  if (/epic\s*games|(^|[^a-z])epic([^a-z]|$)|(^|[^a-z])egs([^a-z]|$)/.test(t)) return 'Epic Games';
  if (/ea\s*app|origin/.test(t)) return 'EA app';
  if (/rockstar|social\s*club/.test(t)) return 'Rockstar';
  if (/battle\.?net/.test(t)) return 'Battle.net';
  if (/(^|[^a-zа-я])(pc|пк)([^a-zа-я]|$)/.test(t)) return 'PC';
  return null;
}

function makeFormat(format: OfferFormat, platform: string): FormatInfo {
  // The platform is shown as a separate chip in the interface, so the label
  // only names the purchase format.
  const formatLabel = format === 'gift' ? 'Подарок' : format === 'key' ? 'Ключ активации' : 'Покупка в Steam';
  return { format, formatLabel, platform };
}

/**
 * Returns the offer format if the listing is a key, a Steam gift, or a trusted
 * store category. Everything account-related returns null.
 */
export function detectFormat(rawTitle: string, hint: FormatHint = {}): FormatInfo | null {
  const title = normalizeText(rawTitle);
  if (!title) return null;
  if (ACCOUNT_RE.test(title) || NON_GAME_RE.test(title)) return null;
  if (isRegionUnavailableInRu(title)) return null;

  if (hint.trustedGift) {
    const platform = normalizePlatform(hint.platform) ?? detectPlatform(title) ?? 'Steam';
    return makeFormat('gift', platform);
  }
  if (hint.trustedKey) {
    const platform = normalizePlatform(hint.platform) ?? detectPlatform(title) ?? 'PC';
    return makeFormat('key', platform);
  }

  if (STEAM_GIFT_RE.test(title)) {
    return makeFormat('gift', 'Steam');
  }

  if (KEY_RE.test(title)) {
    if (/battle\.?net/.test(title) && !hint.platform) return null;
    const platform = normalizePlatform(hint.platform) ?? detectPlatform(title) ?? 'PC';
    return makeFormat('key', platform);
  }

  return null;
}

export function makeOffer(input: Omit<Offer, 'storeName'>): Offer {
  return { ...input, storeName: STORE_NAMES[input.source] };
}

export function roundMoney(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.replace(',', '.').replace(/\s+/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function trimOffers(offers: Offer[], limit: number): Offer[] {
  const seen = new Set<string>();
  const unique: Offer[] = [];
  for (const offer of offers) {
    if (seen.has(offer.id)) continue;
    seen.add(offer.id);
    unique.push(offer);
  }
  unique.sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
  return unique.slice(0, limit);
}
