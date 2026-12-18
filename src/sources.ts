import {
  STORE_NAMES,
  STORE_SITES,
  queryVariants,
  detectFormat,
  isExcludedDlcOrSpinOff,
  looseText,
  makeOffer,
  matchTitle,
  normalizeText,
  roundMoney,
  trimOffers,
} from './classify';
import type { Offer, SearchResponse, SearchStats, SourceId, SourceResult } from './types';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PER_SOURCE_LIMIT = 10;
const REQUEST_TIMEOUT_MS = 8_000;

const BASE_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
};

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

async function fetchJson<T>(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const response = await fetchWithTimeout(url, init, timeoutMs);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return (await response.json()) as T;
}

async function fetchText(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<string> {
  const response = await fetchWithTimeout(url, init, timeoutMs);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return await response.text();
}

// ---------------------------------------------------------------------------
// Plati.Market — public catalog API of the Digiseller/Plati catalogue
// ---------------------------------------------------------------------------

interface PlatiItem {
  product_id: number;
  name: Array<{ locale: string; value: string }>;
  name_url?: string;
  price: number;
  price_before_discount?: number;
  seller_name?: string;
  seller_rating?: number;
}

interface PlatiResponse {
  retval?: number;
  content?: {
    items?: PlatiItem[];
    total_count?: number;
    total_pages?: number;
  };
}

function platiTitle(item: PlatiItem): string {
  const names = Array.isArray(item.name) ? item.name : [];
  const ru = names.find((n) => n.locale === 'ru-RU');
  const en = names.find((n) => n.locale === 'en-US');
  return (ru ?? en ?? names[0])?.value ?? '';
}

async function platiRequest(
  productName: string,
  sortBy: 'popular' | 'price-asc',
  count: number,
  page = 1,
): Promise<PlatiItem[]> {
  const params = new URLSearchParams({
    productName,
    ownerId: 'plati',
    currency: 'RUB',
    page: String(page),
    count: String(count),
    sortBy,
    getProductsRecursive: 'true',
    includeAggregations: 'false',
    fuzzy: 'false',
    lang: 'ru-RU',
  });
  const data = await fetchJson<PlatiResponse>(`https://api.digiseller.com/api/cataloguer/front/products?${params.toString()}`, {
    headers: { ...BASE_HEADERS, Accept: 'application/json' },
  });
  if (data.retval !== undefined && data.retval !== 0) throw new Error(`Plati API retval ${data.retval}`);
  return Array.isArray(data.content?.items) ? data.content!.items : [];
}

function platiToOffer(item: PlatiItem, query: string): Offer | null {
  const title = platiTitle(item);
  if (!title) return null;
  if (isExcludedDlcOrSpinOff(title, query)) return null;
  if (!matchTitle(title, query).matched) return null;

  const format = detectFormat(title);
  if (!format) return null;

  const price = roundMoney(item.price);
  if (price === null || price <= 0) return null;

  const old = roundMoney(item.price_before_discount);
  const id = Number(item.product_id);
  if (!Number.isFinite(id)) return null;

  return makeOffer({
    id: `plati:${id}`,
    source: 'plati',
    title,
    price,
    oldPrice: old !== null && old > price ? old : null,
    format: format.format,
    formatLabel: format.formatLabel,
    platform: format.platform,
    url: `https://plati.market/itm/${id}`,
    seller: item.seller_name?.trim() || null,
    // Some Plati sellers expose a points score instead of a 5-point rating.
    rating: typeof item.seller_rating === 'number' && item.seller_rating > 0 && item.seller_rating <= 5 ? item.seller_rating : null,
    sales: null,
    note: null,
  });
}

async function searchPlati(query: string): Promise<{ offers: Offer[]; note: string | null }> {
  const variants = [query, ...queryVariants(query)].slice(0, 2);

  // The general price-sorted feed is flooded with 10–100 ₽ account rentals, so we
  // also ask Plati directly for gift and key listings and combine the results.
  const requests: Promise<PlatiItem[]>[] = [
    platiRequest(query, 'popular', 100),
    ...variants.flatMap((variant) => [
      platiRequest(`${variant} Steam Gift`, 'price-asc', 40),
      platiRequest(`${variant} key`, 'price-asc', 40),
    ]),
  ];

  const settled = await Promise.allSettled(requests);
  const items: PlatiItem[] = [];
  const fulfilled = settled.filter((r): r is PromiseFulfilledResult<PlatiItem[]> => r.status === 'fulfilled');
  if (fulfilled.length === 0) {
    const reason = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
    throw reason instanceof Error ? reason : new Error('Plati is unavailable');
  }
  for (const result of fulfilled) items.push(...result.value);

  const seen = new Set<number>();
  let offers: Offer[] = [];
  for (const item of items) {
    if (seen.has(Number(item.product_id))) continue;
    seen.add(Number(item.product_id));
    const offer = platiToOffer(item, query);
    if (offer) offers.push(offer);
  }
  offers = trimOffers(offers, PER_SOURCE_LIMIT);

  if (offers.length === 0) {
    // Last chance: the cheapest general listings (up to three pages).
    try {
      const fallback = await Promise.all([1, 2, 3].map((page) => platiRequest(query, 'price-asc', 100, page)));
      const fallbackOffers: Offer[] = [];
      for (const pageItems of fallback) {
        for (const item of pageItems) {
          const offer = platiToOffer(item, query);
          if (offer) fallbackOffers.push(offer);
        }
      }
      offers = trimOffers(fallbackOffers, PER_SOURCE_LIMIT);
    } catch {
      // Keep the empty result; the shop simply has nothing suitable.
    }
  }

  return {
    offers,
    note: offers.length === 0 ? 'Не нашли ключей или подарков по этому запросу.' : null,
  };
}

// ---------------------------------------------------------------------------
// GGSel — public storefront search API
// ---------------------------------------------------------------------------

interface GgselItem {
  id_goods: number;
  url: string;
  name: string;
  content_type_id: number;
  price_wmr?: string | number;
  price_wmr_for_one?: string | number;
  cnt_sell?: number;
  sort?: unknown[];
}

interface GgselResponse {
  data?: {
    items?: GgselItem[];
    total?: number;
  };
  success?: boolean;
}

// Content types that contain game keys and gifts. Accounts, activations with
// login, rentals, Twitch drops and "purchase on your account" are not requested.
const GGSEL_ALLOWED_TYPES = [2, 48, 56];
const GGSEL_TRUSTED_GIFT_TYPES = new Set([48, 56]);
const GGSEL_MAX_PAGES = 4;

async function ggselRequest(term: string, searchAfter: unknown[] = []): Promise<{ items: GgselItem[]; total: number }> {
  const data = await fetchJson<GgselResponse>('https://api.ggsel.com/elastic/goods/query', {
    method: 'POST',
    headers: {
      ...BASE_HEADERS,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://ggsel.net',
      Referer: 'https://ggsel.net/',
    },
    body: JSON.stringify({
      search_term: term,
      limit: 100,
      search_after: searchAfter,
      is_preorders: false,
      with_filters: false,
      with_categories: false,
      sort: 'sortByPriceUp',
      content_type_ids: GGSEL_ALLOWED_TYPES,
      currency: 'RUB',
      lang: 'ru',
    }),
  });
  return {
    items: Array.isArray(data.data?.items) ? data.data!.items : [],
    total: typeof data.data?.total === 'number' ? data.data.total : 0,
  };
}

function ggselToOffer(item: GgselItem, query: string): Offer | null {
  const title = (item.name ?? '').trim();
  if (!title || !item.id_goods || !item.url) return null;
  if (isExcludedDlcOrSpinOff(title, query)) return null;
  if (!matchTitle(title, query).matched) return null;

  const trustedGift = GGSEL_TRUSTED_GIFT_TYPES.has(Number(item.content_type_id));
  const format = detectFormat(title, trustedGift ? { trustedGift: true, platform: 'Steam' } : {});
  if (!format) return null;

  const price = roundMoney(item.price_wmr_for_one ?? item.price_wmr);
  if (price === null || price <= 0) return null;

  const slug = item.url.replace(/^\/+/, '');
  return makeOffer({
    id: `ggsel:${item.id_goods}`,
    source: 'ggsel',
    title,
    price,
    oldPrice: null,
    format: format.format,
    formatLabel: format.formatLabel,
    platform: format.platform,
    url: `https://ggsel.net/catalog/product/${slug}`,
    seller: null,
    rating: null,
    sales: typeof item.cnt_sell === 'number' && item.cnt_sell > 0 ? item.cnt_sell : null,
    note: null,
  });
}

async function searchGgsel(query: string): Promise<{ offers: Offer[]; note: string | null }> {
  const variants = [query, ...queryVariants(query)].slice(0, 3);
  let firstError: unknown = null;

  for (let i = 0; i < variants.length; i += 1) {
    try {
      let searchAfter: unknown[] = [];
      let found: Offer[] = [];
      let total = 0;

      // Cheap spin-offs and misspelled listings can fill the first page, so walk
      // a few price-sorted pages until enough real key/gift offers are collected.
      for (let page = 0; page < GGSEL_MAX_PAGES; page += 1) {
        const result = await ggselRequest(variants[i], searchAfter);
        total = result.total;
        if (result.items.length === 0) break;

        for (const item of result.items) {
          const offer = ggselToOffer(item, query);
          if (offer) found.push(offer);
        }
        found = trimOffers(found, PER_SOURCE_LIMIT);

        const last = result.items[result.items.length - 1];
        const lastSort = Array.isArray(last?.sort) ? last.sort : null;
        if (found.length >= PER_SOURCE_LIMIT || !lastSort) break;
        if (searchAfter.length > 0 && JSON.stringify(lastSort) === JSON.stringify(searchAfter)) break;
        searchAfter = lastSort;

        const seenSoFar = (page + 1) * result.items.length;
        if (total > 0 && seenSoFar >= total) break;
      }

      if (found.length > 0) return { offers: trimOffers(found, PER_SOURCE_LIMIT), note: null };
    } catch (error) {
      if (i === 0) firstError = error;
    }
  }

  if (firstError) throw firstError instanceof Error ? firstError : new Error('GGSel is unavailable');
  return { offers: [], note: 'Не нашли ключей или подарков по этому запросу.' };
}

// ---------------------------------------------------------------------------
// Steambuy — catalog page with embedded initialCatalogData JSON
// ---------------------------------------------------------------------------

interface SteambuyItem {
  id_good: number;
  title: string;
  price: number;
  price_rrc?: number;
  is_gift?: boolean;
  activation?: string;
  url?: string;
  category?: string;
  nal?: number;
}

interface SteambuyData {
  total?: number;
  items?: SteambuyItem[];
}

function parseSteambuyData(html: string): SteambuyData | null {
  const marker = 'window.initialCatalogData';
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const equalsIndex = html.indexOf('=', markerIndex);
  const scriptEnd = html.indexOf('</script>', equalsIndex);
  if (equalsIndex < 0 || scriptEnd < 0) return null;
  let raw = html.slice(equalsIndex + 1, scriptEnd).trim();
  if (raw.endsWith(';')) raw = raw.slice(0, -1).trim();
  try {
    return JSON.parse(raw) as SteambuyData;
  } catch {
    return null;
  }
}

async function steambuyRequest(term: string): Promise<SteambuyItem[]> {
  const url = `https://steambuy.com/catalog/?q=${encodeURIComponent(term)}`;
  const html = await fetchText(url, { headers: { ...BASE_HEADERS, Accept: 'text/html,application/xhtml+xml' } });
  const data = parseSteambuyData(html);
  return Array.isArray(data?.items) ? data!.items : [];
}

function steambuyToOffer(item: SteambuyItem, query: string): Offer | null {
  const title = (item.title ?? '').trim();
  if (!title || !item.id_good) return null;
  if (item.category && item.category !== 'games') return null;
  if (typeof item.nal === 'number' && item.nal <= 0) return null;
  if (typeof item.is_gift !== 'boolean') return null;
  if (isExcludedDlcOrSpinOff(title, query)) return null;
  if (!matchTitle(title, query).matched) return null;

  const format = detectFormat(title, item.is_gift ? { trustedGift: true, platform: item.activation } : { trustedKey: true, platform: item.activation });
  if (!format) return null;

  const price = roundMoney(item.price);
  if (price === null || price <= 0) return null;

  let path = (item.url ?? '').trim();
  if (path && !path.startsWith('/')) path = `/${path}`;
  const url = path ? (path.startsWith('http') ? path : `https://steambuy.com${path}`) : 'https://steambuy.com/catalog/';

  const old = roundMoney(item.price_rrc);
  return makeOffer({
    id: `steambuy:${item.id_good}`,
    source: 'steambuy',
    title,
    price,
    oldPrice: old !== null && old > price ? old : null,
    format: format.format,
    formatLabel: format.formatLabel,
    platform: format.platform,
    url,
    seller: null,
    rating: null,
    sales: null,
    note: null,
  });
}

async function searchSteambuy(query: string): Promise<{ offers: Offer[]; note: string | null }> {
  const variants = [query, ...queryVariants(query)].slice(0, 3);
  let firstError: unknown = null;

  for (let i = 0; i < variants.length; i += 1) {
    try {
      const items = await steambuyRequest(variants[i]);
      const offers = trimOffers(
        items.map((item) => steambuyToOffer(item, query)).filter((offer): offer is Offer => offer !== null),
        PER_SOURCE_LIMIT,
      );
      if (offers.length > 0) return { offers, note: null };
    } catch (error) {
      if (i === 0) firstError = error;
    }
  }

  if (firstError) throw firstError instanceof Error ? firstError : new Error('Steambuy is unavailable');
  return { offers: [], note: 'В Steambuy нет подходящих предложений.' };
}

// ---------------------------------------------------------------------------
// Kupikod — official Steam gift storefront (steam.kupikod.com)
// ---------------------------------------------------------------------------

interface KupikodItem {
  id: number;
  name: string;
  slug: string;
  is_dlc?: boolean;
  min_price?: { rub?: number };
  min_old_price?: { rub?: number };
  min_price_discount_percent?: number;
}

interface KupikodResponse {
  data?: KupikodItem[];
  meta?: { total?: number };
}

async function kupikodRequest(term: string): Promise<KupikodItem[]> {
  const params = new URLSearchParams({ search: term, per_page: '20', page: '1' });
  const data = await fetchJson<KupikodResponse>(
    `https://steam.kupikod.com/api/catalog/compat/gifts/games?${params.toString()}`,
    { headers: { ...BASE_HEADERS, Accept: 'application/json', Referer: 'https://steam.kupikod.com/ru-ru/games' } },
  );
  return Array.isArray(data.data) ? data.data : [];
}

function kupikodToOffer(item: KupikodItem, query: string): Offer | null {
  const title = (item.name ?? '').trim();
  if (!title || !item.id || !item.slug) return null;
  if (item.is_dlc) return null;
  if (isExcludedDlcOrSpinOff(title, query)) return null;

  const price = roundMoney(item.min_price?.rub);
  if (price === null || price <= 0) return null;

  const format = detectFormat(title, { trustedGift: true, platform: 'Steam' });
  if (!format) return null;

  const old = roundMoney(item.min_old_price?.rub);
  return makeOffer({
    id: `kupikod:${item.id}`,
    source: 'kupikod',
    title,
    price,
    oldPrice: old !== null && old > price ? old : null,
    format: format.format,
    formatLabel: format.formatLabel,
    platform: format.platform,
    url: `https://steam.kupikod.com/ru-ru/games/${encodeURIComponent(item.slug)}`,
    seller: null,
    rating: null,
    sales: null,
    note: 'Цена зависит от региона аккаунта Steam',
  });
}

async function searchKupikod(query: string): Promise<{ offers: Offer[]; note: string | null }> {
  const variants = [query, ...queryVariants(query)].slice(0, 4);
  const queryLoose = looseText(query);
  let firstError: unknown = null;

  for (let i = 0; i < variants.length; i += 1) {
    const term = variants[i];
    try {
      const items = await kupikodRequest(term);
      const candidates = items.filter((item) => {
        if (!item.name || item.is_dlc) return false;
        if (isExcludedDlcOrSpinOff(item.name, query)) return false;
        const price = roundMoney(item.min_price?.rub);
        if (price === null || price <= 0) return false;
        return matchTitle(item.name, query).matched;
      });

      if (candidates.length > 0) {
        // "ELDEN RING" should win over "ELDEN RING NIGHTREIGN" when the exact base game is present.
        const exact = candidates.filter((item) => looseText(item.name) === looseText(term) || looseText(item.name) === queryLoose);
        const chosen = exact.length > 0 ? exact : candidates;
        const offers = trimOffers(
          chosen.map((item) => kupikodToOffer(item, query)).filter((offer): offer is Offer => offer !== null),
          PER_SOURCE_LIMIT,
        );
        if (offers.length > 0) return { offers, note: null };
      }
    } catch (error) {
      if (i === 0) firstError = error;
    }
  }

  if (firstError) throw firstError instanceof Error ? firstError : new Error('Kupikod is unavailable');
  return { offers: [], note: 'В Kupikod нет подходящих предложений.' };
}

// ---------------------------------------------------------------------------
// Steam — official store API for the Russian region
// ---------------------------------------------------------------------------

interface SteamSearchItem {
  type: string;
  name: string;
  id: number;
}

interface SteamSearchResponse {
  total?: number;
  items?: SteamSearchItem[];
}

interface SteamAppDetails {
  success?: boolean;
  data?: {
    name?: string;
    type?: string;
    is_free?: boolean;
    price_overview?: {
      currency?: string;
      initial?: number;
      final?: number;
      discount_percent?: number;
    };
  };
}

async function steamStoreSearch(term: string): Promise<SteamSearchItem[]> {
  const params = new URLSearchParams({ term, l: 'russian', cc: 'RU' });
  const data = await fetchJson<SteamSearchResponse>(`https://store.steampowered.com/api/storesearch/?${params.toString()}`, {
    headers: { ...BASE_HEADERS, Accept: 'application/json' },
  });
  return Array.isArray(data.items) ? data.items : [];
}

async function steamAppDetails(appId: number): Promise<SteamAppDetails[string] | null> {
  const params = new URLSearchParams({ appids: String(appId), cc: 'RU', l: 'russian' });
  const data = await fetchJson<Record<string, SteamAppDetails>>(
    `https://store.steampowered.com/api/appdetails?${params.toString()}`,
    { headers: { ...BASE_HEADERS, Accept: 'application/json' } },
  );
  const entry = data[String(appId)];
  return entry?.success && entry.data ? entry : null;
}

function steamOfferFromDetails(app: NonNullable<SteamAppDetails[string]>, query: string): Offer | null {
  const data = app.data;
  if (!data || data.type !== 'game') return null;
  const title = (data.name ?? '').trim();
  if (!title || data.is_free || isExcludedDlcOrSpinOff(title, query)) return null;
  // Editors, benchmarks, demos and other non-game apps must never become offers.
  if (!detectFormat(title, { trustedGift: true, platform: 'Steam' })) return null;

  const priceOverview = data.price_overview;
  if (!priceOverview || priceOverview.currency !== 'RUB') return null;
  const price = typeof priceOverview.final === 'number' ? priceOverview.final / 100 : null;
  if (price === null || price <= 0) return null;
  const old = typeof priceOverview.initial === 'number' ? priceOverview.initial / 100 : null;

  return makeOffer({
    id: 'steam:pending',
    source: 'steam',
    title,
    price,
    oldPrice: old !== null && old > price ? old : null,
    format: 'steam',
    formatLabel: 'Покупка в Steam',
    platform: 'Steam',
    url: '',
    seller: null,
    rating: null,
    sales: null,
    note: 'Официальная покупка на ваш аккаунт Steam',
  });
}

async function searchSteam(query: string): Promise<{ offers: Offer[]; note: string | null }> {
  const variants = [query, ...queryVariants(query)].slice(0, 3);
  let firstError: unknown = null;
  let foundAnyApp = false;

  for (let i = 0; i < variants.length; i += 1) {
    try {
      const items = await steamStoreSearch(variants[i]);
      const matched = items
        .filter(
          (item) =>
            item.type === 'app' &&
            typeof item.id === 'number' &&
            matchTitle(item.name, query).matched &&
            !isExcludedDlcOrSpinOff(item.name, query),
        )
        .map((item) => ({ item, match: matchTitle(item.name, query) }))
        .sort((a, b) => b.match.score - a.match.score || a.item.name.length - b.item.name.length);

      if (matched.length === 0) continue;

      // If the exact game is present in the RU store, never substitute a sequel or spin-off for it.
      const exact = matched.filter((entry) => entry.match.exactTitle);
      const candidates = (exact.length > 0 ? exact : matched).slice(0, 3);
      foundAnyApp = true;

      const evaluated = await Promise.all(
        candidates.map(async (entry) => ({ entry, app: await steamAppDetails(entry.item.id).catch(() => null) })),
      );

      for (const { entry, app } of evaluated) {
        if (!app?.data || app.data.type !== 'game') continue;
        const data = app.data;

        if (data.is_free) {
          const title = (data.name ?? entry.item.name).trim();
          if (!title || isExcludedDlcOrSpinOff(title, query)) continue;
          if (!detectFormat(title, { trustedGift: true, platform: 'Steam' })) continue;
          return {
            offers: [
              makeOffer({
                id: `steam:${entry.item.id}`,
                source: 'steam',
                title,
                price: 0,
                oldPrice: null,
                format: 'steam',
                formatLabel: 'Бесплатно в Steam',
                platform: 'Steam',
                url: `https://store.steampowered.com/app/${entry.item.id}/?l=russian`,
                seller: null,
                rating: null,
                sales: null,
                note: 'Бесплатная игра в Steam',
              }),
            ],
            note: null,
          };
        }

        const draft = steamOfferFromDetails(app, query);
        if (!draft) continue;

        return {
          offers: [
            {
              ...draft,
              id: `steam:${entry.item.id}`,
              url: `https://store.steampowered.com/app/${entry.item.id}/?l=russian`,
            },
          ],
          note: null,
        };
      }
    } catch (error) {
      console.error('[steam]', i, error instanceof Error ? error.message : error);
      if (i === 0) firstError = error;
    }
  }

  if (firstError && !foundAnyApp) throw firstError instanceof Error ? firstError : new Error('Steam is unavailable');
  return {
    offers: [],
    note: foundAnyApp
      ? 'Игра недоступна для покупки в российском Steam.'
      : 'Игра не найдена в российском Steam.',
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

interface SourceRunner {
  id: SourceId;
  search: (query: string) => Promise<{ offers: Offer[]; note: string | null }>;
}

const RUNNERS: SourceRunner[] = [
  { id: 'plati', search: searchPlati },
  { id: 'ggsel', search: searchGgsel },
  { id: 'steambuy', search: searchSteambuy },
  { id: 'kupikod', search: searchKupikod },
  { id: 'steam', search: searchSteam },
];

const STORE_ORDER: Record<SourceId, number> = { plati: 0, ggsel: 1, steambuy: 2, kupikod: 3, steam: 4 };

type SourceOutcome = { ok: true; offers: Offer[]; note: string | null } | { ok: false; error: string };

async function runSource(runner: SourceRunner, query: string): Promise<SourceOutcome> {
  try {
    const result = await runner.search(query);
    return { ok: true, offers: result.offers, note: result.note };
  } catch (error) {
    console.error(`[source:${runner.id}]`, error instanceof Error ? error.message : error);
    return { ok: false, error: 'Магазин не ответил. Попробуйте позже.' };
  }
}

export async function searchAllSources(query: string): Promise<SearchResponse> {
  const startedAt = performance.now();

  const settled = await Promise.all(
    RUNNERS.map(async (runner) => {
      const sourceStartedAt = performance.now();
      const outcome = await runSource(runner, query);
      return { runner, outcome, ms: Math.round(performance.now() - sourceStartedAt) };
    }),
  );

  const sources: SourceResult[] = settled.map(({ runner, outcome, ms }) => ({
    id: runner.id,
    name: STORE_NAMES[runner.id],
    siteUrl: STORE_SITES[runner.id],
    ok: outcome.ok,
    offers: outcome.ok ? [...outcome.offers].sort((a, b) => a.price - b.price) : [],
    error: outcome.ok ? null : outcome.error,
    note: outcome.ok ? outcome.note : null,
    ms,
  }));

  const offers = sources
    .flatMap((source) => source.offers)
    .sort((a, b) => a.price - b.price || STORE_ORDER[a.source] - STORE_ORDER[b.source] || a.title.localeCompare(b.title));

  const storeMinimums = sources
    .filter((source) => source.offers.length > 0)
    .map((source) => Math.min(...source.offers.map((offer) => offer.price)));

  const lowest = offers.length > 0 ? offers[0].price : null;
  const highestStoreMinimum = storeMinimums.length > 1 ? Math.max(...storeMinimums) : null;
  const savings =
    lowest !== null && highestStoreMinimum !== null ? Math.max(0, Math.round(highestStoreMinimum - lowest)) : null;

  const stats: SearchStats = {
    lowest,
    highestStoreMinimum,
    savings: savings !== null && savings > 0 ? savings : null,
    offersCount: offers.length,
    storesWithOffers: storeMinimums.length,
    storesTotal: sources.length,
  };

  return {
    query,
    offers,
    sources,
    stats,
    cached: false,
    tookMs: Math.round(performance.now() - startedAt),
    generatedAt: new Date().toISOString(),
  };
}

/** Small helper used by the server's in-memory cache. */
export function normalizeQuery(raw: string): string {
  return normalizeText(raw).slice(0, 100);
}
