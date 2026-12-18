import { join } from 'node:path';
import { searchAllSources, normalizeQuery } from './sources';
import type { SearchResponse } from './types';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = '127.0.0.1';
const PUBLIC_DIR = join(import.meta.dir, '..', 'public');
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

interface CacheEntry {
  expiresAt: number;
  data: SearchResponse;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<SearchResponse>>();

function getCached(key: string): SearchResponse | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  // Refresh insertion order for a simple LRU eviction.
  cache.delete(key);
  cache.set(key, entry);
  return { ...entry.data, cached: true };
}

function setCached(key: string, data: SearchResponse): void {
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

async function searchWithCache(query: string): Promise<SearchResponse> {
  const key = query;
  const cached = getCached(key);
  if (cached) return cached;

  const pending = inFlight.get(key);
  if (pending) {
    const result = await pending;
    return { ...result, cached: true };
  }

  const promise = searchAllSources(query)
    .then((result) => {
      // Cache only complete answers. If a shop failed, the next attempt should retry it.
      if (result.sources.every((source) => source.ok)) setCached(key, result);
      return result;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return await promise;
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

const STATIC_FILES: Record<string, { path: string; type: string; cacheControl: string }> = {
  '/': { path: 'index.html', type: 'text/html; charset=utf-8', cacheControl: 'no-cache' },
  '/index.html': { path: 'index.html', type: 'text/html; charset=utf-8', cacheControl: 'no-cache' },
  '/styles.css': { path: 'styles.css', type: 'text/css; charset=utf-8', cacheControl: 'no-cache' },
  '/app.js': { path: 'app.js', type: 'text/javascript; charset=utf-8', cacheControl: 'no-cache' },
  '/favicon.svg': { path: 'favicon.svg', type: 'image/svg+xml', cacheControl: 'public, max-age=86400' },
  '/robots.txt': { path: 'robots.txt', type: 'text/plain; charset=utf-8', cacheControl: 'public, max-age=86400' },
};

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

async function handleSearch(request: Request, url: URL): Promise<Response> {
  const raw = url.searchParams.get('q') ?? '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length < 2) {
    return jsonResponse({ error: 'Введите название игры — минимум 2 символа.' }, 400);
  }
  if (collapsed.length > 100) {
    return jsonResponse({ error: 'Слишком длинный запрос. Максимум 100 символов.' }, 400);
  }

  const query = normalizeQuery(collapsed);
  if (!query) {
    return jsonResponse({ error: 'Введите название игры.' }, 400);
  }

  try {
    const result = await searchWithCache(query);
    return jsonResponse(result);
  } catch (error) {
    console.error('[search]', error instanceof Error ? error.stack ?? error.message : error);
    return jsonResponse({ error: 'Не удалось выполнить поиск. Попробуйте ещё раз.' }, 500);
  }
}

async function handleStatic(request: Request, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD', ...SECURITY_HEADERS } });
  }

  const file = STATIC_FILES[url.pathname];
  if (!file) {
    const accept = request.headers.get('accept') ?? '';
    if (accept.includes('text/html')) {
      const indexFile = Bun.file(join(PUBLIC_DIR, 'index.html'));
      if (await indexFile.exists()) {
        return new Response(indexFile, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS },
        });
      }
    }
    return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS } });
  }

  const bunFile = Bun.file(join(PUBLIC_DIR, file.path));
  if (!(await bunFile.exists())) {
    return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS } });
  }

  const headers: Record<string, string> = {
    'Content-Type': file.type,
    'Cache-Control': file.cacheControl,
    ...SECURITY_HEADERS,
  };
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(bunFile, { headers });
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 60,
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/api/search') {
      if (request.method !== 'GET') {
        return jsonResponse({ error: 'Метод не поддерживается.' }, 405, { Allow: 'GET' });
      }
      return handleSearch(request, url);
    }

    if (url.pathname === '/api/health') {
      return jsonResponse({ ok: true, service: 'tsenomer', time: new Date().toISOString() });
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ error: 'Не найдено.' }, 404);
    }

    return handleStatic(request, url);
  },
});

console.log(`Ценомер запущен: http://${HOST}:${server.port}`);
