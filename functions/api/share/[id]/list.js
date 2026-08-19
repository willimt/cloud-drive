// 分享目录浏览（文件夹分享）
import { json, listDir } from '../../../_shared/bucket.js';
import { getShareToken } from '../../../_shared/auth.js';
import { getShare, isShareExpired } from '../../../_shared/share.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const id = context.params.id;
  const share = await getShare(env.BUCKET, id);
  if (!share) return json({ error: '链接不存在' }, 404);
  if (isShareExpired(share)) return json({ error: '链接已过期', expired: true }, 410);
  if (!share.isFolder) return json({ error: '这是文件分享' }, 400);

  const token = await getShareToken(request, env, id);
  if (!token) return json({ error: '需要密码' }, 401);

  const base = share.path.endsWith('/') ? share.path : share.path + '/';
  const url = new URL(request.url);
  const rel = (url.searchParams.get('path') || '').replace(/^\/+/, '');
  const abs = rel ? base + rel : base;
  if (abs !== base && !abs.startsWith(base)) return json({ error: '路径越界' }, 400);

  const { files, folders } = await listDir(env.BUCKET, abs);
  return json({
    root: share.path,
    name: share.name,
    folders: folders.map((f) => f.slice(base.length)),
    files: files.map((f) => ({
      name: f.name,
      size: f.size,
      uploaded: f.uploaded,
      contentType: f.contentType,
      path: f.key,
      rel: f.key.slice(base.length),
    })),
  });
}
