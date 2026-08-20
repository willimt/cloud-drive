// 分享信息（公开，用于分享页判断是否需要密码）
import { json } from '../../../_shared/bucket.js';
import { getShare, isShareExpired } from '../../../_shared/share.js';
import { getShareToken } from '../../../_shared/auth.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const id = context.params.id;
  const share = await getShare(env.BUCKET, id);
  if (!share) return json({ error: '链接不存在' }, 404);
  if (isShareExpired(share)) return json({ error: '链接已过期', expired: true }, 410);

  const token = await getShareToken(request, env, id);
  return json({
    id: share.id,
    name: share.name,
    isFolder: !!share.isFolder,
    root: share.path,
    needsPassword: !!share.passwordHash,
    authenticated: !!token,
    expiresAt: share.expiresAt || null,
  }, 200, { 'Cache-Control': 'no-store' });
}
