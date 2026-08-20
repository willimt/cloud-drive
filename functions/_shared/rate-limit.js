// 轻量登录限流：状态保存在 R2，适合单用户个人云盘。
import { SYSTEM } from './bucket.js';

const WINDOW_MS = 10 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const encoder = new TextEncoder();

function clientAddress(request) {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  const forwarded = request.headers.get('X-Forwarded-For');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'local-development';
}

async function digestHex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function stateKey(request, scope) {
  return SYSTEM + 'auth-rate/' + (await digestHex(String(scope || 'owner') + ':' + clientAddress(request))) + '.json';
}

async function readState(bucket, key) {
  try {
    const obj = await bucket.get(key);
    return obj
      ? { value: JSON.parse(await obj.text()), etag: obj.etag || obj.httpEtag }
      : { value: null, etag: null };
  } catch (e) {
    return { value: null, etag: null };
  }
}

async function writeState(bucket, key, state, etag) {
  const stored = await bucket.put(key, JSON.stringify(state), {
    onlyIf: etag ? { etagMatches: etag } : new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: 'application/json' },
  });
  return !!stored;
}

export async function checkLoginRateLimit(request, bucket, now = Date.now(), scope = 'owner') {
  const key = await stateKey(request, scope);
  const { value: state } = await readState(bucket, key);
  if (!state || !state.blockedUntil || state.blockedUntil <= now) {
    return { allowed: true, key };
  }
  return {
    allowed: false,
    key,
    retryAfter: Math.max(1, Math.ceil((state.blockedUntil - now) / 1000)),
  };
}

export async function recordLoginFailure(request, bucket, now = Date.now(), scope = 'owner') {
  const key = await stateKey(request, scope);
  // R2 条件写入将并行的“读-改-写”冲突转为重试，避免丢失失败计数。
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await readState(bucket, key);
    let state = current.value;
    if (!state || !state.windowStartedAt || now - state.windowStartedAt >= WINDOW_MS) {
      state = { windowStartedAt: now, failures: 0, blockedUntil: null };
    } else {
      state = Object.assign({}, state);
    }
    state.failures += 1;
    if (state.failures >= MAX_FAILURES) state.blockedUntil = now + BLOCK_MS;
    if (!(await writeState(bucket, key, state, current.etag))) continue;
    return {
      blocked: !!state.blockedUntil,
      retryAfter: state.blockedUntil ? Math.ceil((state.blockedUntil - now) / 1000) : 0,
    };
  }
  throw new Error('登录限流状态并发更新过于频繁');
}

export async function clearLoginFailures(request, bucket, scope = 'owner') {
  await bucket.delete(await stateKey(request, scope));
}

export const loginRateLimitConfig = {
  windowMs: WINDOW_MS,
  blockMs: BLOCK_MS,
  maxFailures: MAX_FAILURES,
};
