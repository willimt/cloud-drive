// 分享密码校验：校验通过后签发分享会话 Cookie
import { json } from '../../../_shared/bucket.js';
import { signToken, sessionCookie, isHttps } from '../../../_shared/auth.js';
import { getShare, isShareExpired, verifySharePassword } from '../../../_shared/share.js';
import {
  checkLoginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
} from '../../../_shared/rate-limit.js';

const SHARE_TTL = 24 * 3600; // 分享会话 1 天

export async function onRequestPost(context) {
  const { request, env } = context;
  const id = context.params.id;
  const share = await getShare(env.BUCKET, id);
  if (!share) return json({ error: '链接不存在' }, 404);
  if (isShareExpired(share)) return json({ error: '链接已过期', expired: true }, 410);
  const rateScope = 'share-' + id;
  if (share.passwordHash) {
    const rate = await checkLoginRateLimit(request, env.BUCKET, Date.now(), rateScope);
    if (!rate.allowed) {
      return json({ error: '密码尝试次数过多，请稍后再试' }, 429, {
        'Retry-After': String(rate.retryAfter),
      });
    }
  }

  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  const password = String(body.password || '');
  const ok = password.length <= 128 && await verifySharePassword(password, share);
  if (!ok) {
    const failed = await recordLoginFailure(request, env.BUCKET, Date.now(), rateScope);
    return json(
      { ok: false, error: failed.blocked ? '密码错误，尝试次数过多' : '密码错误' },
      failed.blocked ? 429 : 401,
      failed.blocked ? { 'Retry-After': String(failed.retryAfter) } : undefined
    );
  }
  if (share.passwordHash) await clearLoginFailures(request, env.BUCKET, rateScope);

  const token = await signToken({ type: 'share', sid: id }, env, SHARE_TTL * 1000);
  const secure = isHttps(request);
  return json({ ok: true }, 200, {
    'Set-Cookie': sessionCookie(token, SHARE_TTL, secure, 'fd_share_' + id),
  });
}
