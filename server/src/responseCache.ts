import { gzipSync, gunzipSync } from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * GET 响应缓存（按用户 + 完整 URL 维度）。
 *
 * 设计目标：
 * - 高并发下重复读取（工作台/甘特/看板等列表）只构建一次 JSON，后续直接复用；
 * - 使用 gzip 存储与传输，显著降低内存与带宽占用（内存上限可配置）；
 * - ETag + 304 让浏览器重复加载时零响应体；
 * - TTL 很短（默认 1s），写入方（onResponse 钩子）会主动清理该用户的缓存，
 *   保证自己写入后立即可见；其他用户最多 1s 后可见（SSE 客户端会延迟到 TTL 后刷新）。
 */

const TTL_MS = Number(process.env.RESPONSE_CACHE_TTL_MS ?? 1000);
const MAX_ENTRIES = Number(process.env.RESPONSE_CACHE_MAX_ENTRIES ?? 1024);
const MAX_BYTES = Number(process.env.RESPONSE_CACHE_MAX_BYTES ?? 32 * 1024 * 1024);

interface CacheEntry {
  scope: string;
  body: Buffer;
  etag: string;
  createdAt: number;
}

const store = new Map<string, CacheEntry>();
let totalBytes = 0;
let etagSeq = 1;

function evictIfNeeded(): void {
  while (store.size > MAX_ENTRIES || totalBytes > MAX_BYTES) {
    const oldestKey = store.keys().next().value as string | undefined;
    if (oldestKey == null) break;
    const entry = store.get(oldestKey);
    store.delete(oldestKey);
    if (entry) totalBytes -= entry.body.length;
  }
}

/** 写入后清理该用户的全部缓存（自己的下一次读取必然是新数据） */
export function purgeUserCache(userId: number): void {
  const scope = String(userId);
  const prefix = `${scope}:`;
  for (const [key, entry] of store) {
    if (entry.scope === scope || entry.scope.startsWith(prefix)) {
      store.delete(key);
      totalBytes -= entry.body.length;
    }
  }
}

/** 清理指定 scope 的缓存（例如全局群组数据） */
export function purgeScope(scope: string): void {
  for (const [key, entry] of store) {
    if (entry.scope === scope) {
      store.delete(key);
      totalBytes -= entry.body.length;
    }
  }
}

export function responseCacheStats(): { entries: number; bytes: number } {
  return { entries: store.size, bytes: totalBytes };
}

/** 清空全部缓存（仅用于群组/成员等低频全局变更） */
export function clearResponseCache(): void {
  store.clear();
  totalBytes = 0;
}

function acceptsGzip(request: FastifyRequest): boolean {
  return /\bgzip\b/i.test(String(request.headers['accept-encoding'] ?? ''));
}

function matchesEtag(request: FastifyRequest, etag: string): boolean {
  const header = request.headers['if-none-match'];
  if (!header) return false;
  return String(header)
    .split(',')
    .some((v) => v.trim() === etag);
}

/**
 * 返回统一的 { code: 0, message: 'ok', data } JSON（带缓存与 ETag）。
 * build 只在缓存未命中时执行。
 */
export function cachedJson(
  request: FastifyRequest,
  reply: FastifyReply,
  scope: string,
  build: () => unknown
): FastifyReply {
  const key = `${scope}:${request.raw.url ?? ''}`;
  const now = Date.now();

  let entry = store.get(key);
  if (entry && now - entry.createdAt > TTL_MS) {
    store.delete(key);
    totalBytes -= entry.body.length;
    entry = undefined;
  }

  reply.header('Cache-Control', 'private, max-age=0, must-revalidate');

  if (entry) {
    store.delete(key);
    store.set(key, entry);
    reply.header('ETag', entry.etag);
    if (matchesEtag(request, entry.etag)) {
      return reply.status(304).send();
    }
    if (acceptsGzip(request)) {
      return reply
        .header('Content-Encoding', 'gzip')
        .type('application/json; charset=utf-8')
        .send(entry.body);
    }
    return reply.type('application/json; charset=utf-8').send(gunzipSync(entry.body));
  }

  const payload = JSON.stringify({ code: 0, message: 'ok', data: build() });
  const body = gzipSync(Buffer.from(payload, 'utf8'), { level: 1 });
  const etag = `W/"tb-${etagSeq++}"`;
  const fresh: CacheEntry = { scope, body, etag, createdAt: now };
  store.set(key, fresh);
  totalBytes += body.length;
  evictIfNeeded();

  reply.header('ETag', etag);
  if (matchesEtag(request, etag)) {
    return reply.status(304).send();
  }
  if (acceptsGzip(request)) {
    return reply
      .header('Content-Encoding', 'gzip')
      .type('application/json; charset=utf-8')
      .send(body);
  }
  return reply.type('application/json; charset=utf-8').send(payload);
}
