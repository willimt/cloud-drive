// 登录 / 登出 / 检查登录状态
import { json } from '../_shared/bucket.js';
import {
  signToken,
  getOwnerSession,
  timingSafeEqual,
  sessionCookie,
  clearCookie,
  isHttps,
} from '../_shared/auth.js';
import { checkLoginRateLimit, recordLoginFailure, clearLoginFailures } from '../_shared/rate-limit.js';

const SESSION_TTL = 7 * 24 * 3600; // 7 天

export async function onRequestGet(context) {
  const session = await getOwnerSession(context.request, context.env);
  return json({ authenticated: !!session });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.AUTH_PASSWORD) return json({ ok: false, error: '服务端尚未配置 AUTH_PASSWORD' }, 500);

  const rate = await checkLoginRateLimit(request, env.BUCKET);
  if (!rate.allowed) {
    return json(
      { ok: false, error: '密码尝试次数过多，请稍后再试', retryAfter: rate.retryAfter },
      429,
      { 'Retry-After': String(rate.retryAfter) }
    );
  }

  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  const pass = String(body.password || '');
  if (pass.length > 1024) return json({ ok: false, error: '密码输入过长' }, 400);
  const ok = timingSafeEqual(pass, env.AUTH_PASSWORD);
  if (!ok) {
    const failed = await recordLoginFailure(request, env.BUCKET);
    return json(
      {
        ok: false,
        error: failed.blocked ? '密码错误，尝试次数过多，请稍后再试' : '密码错误',
        retryAfter: failed.retryAfter || undefined,
      },
      failed.blocked ? 429 : 401,
      failed.blocked ? { 'Retry-After': String(failed.retryAfter) } : undefined
    );
  }

  await clearLoginFailures(request, env.BUCKET);

  const token = await signToken({ type: 'owner' }, env, SESSION_TTL * 1000);
  const secure = isHttps(request);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_TTL, secure) });
}

export async function onRequestDelete(context) {
  const secure = isHttps(context.request);
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie('fd_session', secure) });
}
