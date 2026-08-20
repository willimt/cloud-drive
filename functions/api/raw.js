// 下载 / 预览：管理员会话或分享会话均可访问，支持 Range（视频拖动进度）
import { parsePath, json } from '../_shared/bucket.js';
import { getOwnerSession, getShareTokens } from '../_shared/auth.js';
import { getShare, isShareExpired } from '../_shared/share.js';
import { normalizeUserPath } from '../_shared/validation.js';
import { serveObject } from '../_shared/serve-object.js';

async function isAllowed(request, env, path) {
  const owner = await getOwnerSession(request, env);
  if (owner) return true;

  const tokens = await getShareTokens(request, env);
  for (const token of tokens) {
    const share = await getShare(env.BUCKET, token.sid);
    if (!share || isShareExpired(share)) continue;
    if (!share.isFolder && share.path === path) return true;
    if (share.isFolder) {
      const root = share.path.replace(/\/+$/, '');
      if (path === root || path.startsWith(root + '/')) return true;
    }
  }
  return false;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const checked = normalizeUserPath(parsePath(request), { directory: false });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const path = checked.value;
  const dl = url.searchParams.get('dl') === '1';
  const thumbnail = url.searchParams.get('thumb') === '1';

  if (!(await isAllowed(request, env, path))) {
    return json({ error: '未授权' }, 401);
  }

  return serveObject(request, env.BUCKET, path, { download: dl, thumbnail });
}
