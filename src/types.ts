export type SourceId = 'plati' | 'ggsel' | 'steambuy' | 'kupikod' | 'steam';

/** What the user looks for: a base game or only DLC/add-ons. */
export type SearchMode = 'game' | 'dlc';

export type OfferFormat = 'key' | 'gift' | 'steam';

export interface Offer {
  id: string;
  source: SourceId;
  storeName: string;
  title: string;
  price: number;
  oldPrice: number | null;
  format: OfferFormat;
  formatLabel: string;
  platform: string;
  url: string;
  seller: string | null;
  rating: number | null;
  sales: number | null;
  note: string | null;
}

export interface SourceResult {
  id: SourceId;
  name: string;
  siteUrl: string;
  ok: boolean;
  offers: Offer[];
  error: string | null;
  note: string | null;
  ms: number;
}

export interface SearchStats {
  lowest: number | null;
  highestStoreMinimum: number | null;
  savings: number | null;
  offersCount: number;
  storesWithOffers: number;
  storesTotal: number;
}

export interface SearchResponse {
  query: string;
  mode: SearchMode;
  offers: Offer[];
  sources: SourceResult[];
  stats: SearchStats;
  cached: boolean;
  tookMs: number;
  generatedAt: string;
}
