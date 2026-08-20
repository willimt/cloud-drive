import { json } from '../../../_shared/bucket.js';
import { getShareToken } from '../../../_shared/auth.js';
import { getShare, isShareExpired } from '../../../_shared/share.js';
import { normalizeUserPath } from '../../../_shared/validation.js';
import { serveObject } from '../../../_shared/serve-object.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const id = context.params.id;
  const share = await getShare(env.BUCKET, id);
  if (!share) return json({ error: '链接不存在' }, 404);
  if (isShareExpired(share)) return json({ error: '链接已过期', expired: true }, 410);
  if (!(await getShareToken(request, env, id))) return json({ error: '需要分享验证' }, 401);

  const url = new URL(request.url);
  let path = share.path;
  if (share.isFolder) {
    const checked = normalizeUserPath(url.searchParams.get('path') || '', {
      allowEmpty: false,
      directory: false,
    });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const base = share.path.endsWith('/') ? share.path : share.path + '/';
    path = base + checked.value;
    if (!path.startsWith(base)) return json({ error: '路径越界' }, 400);
  }
  return serveObject(request, env.BUCKET, path, {
    download: url.searchParams.get('dl') === '1',
  });
}
