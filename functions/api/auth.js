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

const SESSION_TTL = 7 * 24 * 3600; // 7 天

export async function onRequestGet(context) {
  const session = await getOwnerSession(context.request, context.env);
  return json({ authenticated: !!session });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  const pass = String(body.password || '');
  const ok = env.AUTH_PASSWORD && timingSafeEqual(pass, env.AUTH_PASSWORD);
  if (!ok) return json({ ok: false, error: '密码错误' }, 401);

  const token = await signToken({ type: 'owner' }, env, SESSION_TTL * 1000);
  const secure = isHttps(request);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_TTL, secure) });
}

export async function onRequestDelete(context) {
  const secure = isHttps(context.request);
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie('fd_session', secure) });
}
