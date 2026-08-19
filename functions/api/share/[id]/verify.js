// 分享密码校验：校验通过后签发分享会话 Cookie
import { json } from '../../../_shared/bucket.js';
import { signToken, sessionCookie, isHttps } from '../../../_shared/auth.js';
import { getShare, isShareExpired, verifySharePassword } from '../../../_shared/share.js';

const SHARE_TTL = 24 * 3600; // 分享会话 1 天

export async function onRequestPost(context) {
  const { request, env } = context;
  const id = context.params.id;
  const share = await getShare(env.BUCKET, id);
  if (!share) return json({ error: '链接不存在' }, 404);
  if (isShareExpired(share)) return json({ error: '链接已过期', expired: true }, 410);

  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  const ok = await verifySharePassword(String(body.password || ''), share);
  if (!ok) return json({ ok: false, error: '密码错误' }, 401);

  const token = await signToken({ type: 'share', sid: id }, env, SHARE_TTL * 1000);
  const secure = isHttps(request);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SHARE_TTL, secure, 'fd_share') });
}
