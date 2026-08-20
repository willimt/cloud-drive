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

async function stateKey(request) {
  return SYSTEM + 'auth-rate/' + (await digestHex(clientAddress(request))) + '.json';
}

async function readState(bucket, key) {
  try {
    const obj = await bucket.get(key);
    return obj ? JSON.parse(await obj.text()) : null;
  } catch (e) {
    return null;
  }
}

async function writeState(bucket, key, state) {
  await bucket.put(key, JSON.stringify(state), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function checkLoginRateLimit(request, bucket, now = Date.now()) {
  const key = await stateKey(request);
  const state = await readState(bucket, key);
  if (!state || !state.blockedUntil || state.blockedUntil <= now) {
    return { allowed: true, key };
  }
  return {
    allowed: false,
    key,
    retryAfter: Math.max(1, Math.ceil((state.blockedUntil - now) / 1000)),
  };
}

export async function recordLoginFailure(request, bucket, now = Date.now()) {
  const key = await stateKey(request);
  let state = await readState(bucket, key);
  if (!state || !state.windowStartedAt || now - state.windowStartedAt >= WINDOW_MS) {
    state = { windowStartedAt: now, failures: 0, blockedUntil: null };
  }
  state.failures += 1;
  if (state.failures >= MAX_FAILURES) state.blockedUntil = now + BLOCK_MS;
  await writeState(bucket, key, state);
  return {
    blocked: !!state.blockedUntil,
    retryAfter: state.blockedUntil ? Math.ceil((state.blockedUntil - now) / 1000) : 0,
  };
}

export async function clearLoginFailures(request, bucket) {
  await bucket.delete(await stateKey(request));
}

export const loginRateLimitConfig = {
  windowMs: WINDOW_MS,
  blockMs: BLOCK_MS,
  maxFailures: MAX_FAILURES,
};
