import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { searchAllSources, normalizeQuery, suggestTitles } from './sources.ts';
import { EMBEDDED_ASSETS_BASE64 } from './embedded-assets.ts';
import type { SearchMode, SearchResponse } from './types.ts';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = '127.0.0.1';
const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

interface CacheEntry {
  expiresAt: number;
  data: SearchResponse;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<SearchResponse>>();

const SUGGEST_TTL_MS = 10 * 60 * 1000;
const SUGGEST_MAX_ENTRIES = 500;
const suggestCache = new Map<string, { expiresAt: number; items: string[] }>();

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

async function searchWithCache(query: string, mode: SearchMode): Promise<SearchResponse> {
  const key = `${mode}:${query}`;
  const cached = getCached(key);
  if (cached) return cached;

  const pending = inFlight.get(key);
  if (pending) {
    const result = await pending;
    return { ...result, cached: true };
  }

  const promise = searchAllSources(query, mode)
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

interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): ApiResponse {
  return {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

function textResponse(body: string, status: number, extraHeaders: Record<string, string> = {}): ApiResponse {
  return {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
    body,
  };
}

function send(res: ServerResponse, response: ApiResponse, omitBody = false): void {
  res.writeHead(response.status, response.headers);
  res.end(omitBody ? undefined : response.body);
}

async function handleSearch(url: URL): Promise<ApiResponse> {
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

  const mode: SearchMode = url.searchParams.get('mode') === 'dlc' ? 'dlc' : 'game';

  try {
    const result = await searchWithCache(query, mode);
    return jsonResponse(result);
  } catch (error) {
    console.error('[search]', error instanceof Error ? error.stack ?? error.message : error);
    return jsonResponse({ error: 'Не удалось выполнить поиск. Попробуйте ещё раз.' }, 500);
  }
}

async function suggestWithCache(query: string, mode: SearchMode): Promise<string[]> {
  const key = `${mode}:${query.toLowerCase()}`;
  const cached = suggestCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const items = await suggestTitles(query, mode);
  suggestCache.set(key, { expiresAt: Date.now() + SUGGEST_TTL_MS, items });
  while (suggestCache.size > SUGGEST_MAX_ENTRIES) {
    const oldestKey = suggestCache.keys().next().value;
    if (oldestKey === undefined) break;
    suggestCache.delete(oldestKey);
  }
  return items;
}

async function handleSuggest(url: URL): Promise<ApiResponse> {
  const raw = url.searchParams.get('q') ?? '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length < 2 || collapsed.length > 100) {
    return jsonResponse({ items: [] });
  }
  const mode: SearchMode = url.searchParams.get('mode') === 'dlc' ? 'dlc' : 'game';
  try {
    const items = await suggestWithCache(collapsed, mode);
    return jsonResponse({ items });
  } catch (error) {
    console.error('[suggest]', error instanceof Error ? error.stack ?? error.message : error);
    return jsonResponse({ items: [] });
  }
}

interface StaticResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer | null;
}

async function readStaticFile(path: string): Promise<Buffer | null> {
  try {
    return await readFile(join(PUBLIC_DIR, path));
  } catch {
    // In the compiled .exe the public folder is not next to the file, so use the embedded copy.
  }
  const embedded = EMBEDDED_ASSETS_BASE64[path];
  return embedded ? Buffer.from(embedded, 'base64') : null;
}

async function handleStatic(request: IncomingMessage, url: URL): Promise<StaticResult> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return { status: 405, headers: { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD', ...SECURITY_HEADERS }, body: Buffer.from('Method Not Allowed') };
  }

  const file = STATIC_FILES[url.pathname];
  if (!file) {
    const accept = request.headers.accept ?? '';
    if (accept.includes('text/html')) {
      const indexBody = await readStaticFile('index.html');
      if (indexBody) {
        return {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS },
          body: indexBody,
        };
      }
    }
    return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }, body: Buffer.from('Not Found') };
  }

  const body = await readStaticFile(file.path);
  if (!body) {
    return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }, body: Buffer.from('Not Found') };
  }

  return {
    status: 200,
    headers: {
      'Content-Type': file.type,
      'Cache-Control': file.cacheControl,
      ...SECURITY_HEADERS,
    },
    body,
  };
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', `http://${HOST}:${PORT}`);
  const isHead = request.method === 'HEAD';

  if (url.pathname === '/api/search') {
    if (request.method !== 'GET') {
      send(response, jsonResponse({ error: 'Метод не поддерживается.' }, 405, { Allow: 'GET' }));
      return;
    }
    send(response, await handleSearch(url));
    return;
  }

  if (url.pathname === '/api/suggest') {
    if (request.method !== 'GET') {
      send(response, jsonResponse({ error: 'Метод не поддерживается.' }, 405, { Allow: 'GET' }));
      return;
    }
    send(response, await handleSuggest(url));
    return;
  }

  if (url.pathname === '/api/health') {
    send(response, jsonResponse({ ok: true, service: 'tsenomer', time: new Date().toISOString() }), isHead);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    send(response, jsonResponse({ error: 'Не найдено.' }, 404), isHead);
    return;
  }

  const result = await handleStatic(request, url);
  response.writeHead(result.status, result.headers);
  response.end(isHead ? undefined : result.body);
}

function openInBrowser(url: string): void {
  const command = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the browser is optional; the site still works at the printed URL.
  }
}

export interface StartOptions {
  openBrowser?: boolean;
}

export function startServer(options: StartOptions = {}) {
  const url = `http://${HOST}:${PORT}`;

  const server = createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error('[server]', error instanceof Error ? error.stack ?? error.message : error);
      if (!response.headersSent) {
        response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      }
      response.end('Internal Server Error');
    });
  });

  server.keepAliveTimeout = 60_000;

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      if (options.openBrowser) {
        // The site is probably already running: just show it.
        console.log(`Сайт уже запущен: ${url}`);
        openInBrowser(url);
        setTimeout(() => process.exit(0), 500);
        return;
      }
      console.error(`Порт ${PORT} уже занят. Запустите с другим портом: PORT=4000 node src/server.ts`);
    } else {
      console.error('[server]', error);
    }
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    console.log(`Ценомер запущен: ${url}`);
    if (options.openBrowser) {
      openInBrowser(url);
      console.log('Страница откроется в браузере.');
      console.log('Не закрывайте это окно, пока пользуетесь сайтом.');
      console.log('Чтобы выключить сайт, закройте это окно.');
    }
  });

  return server;
}
