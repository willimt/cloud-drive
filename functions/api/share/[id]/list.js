// 分享目录浏览（文件夹分享）
import { json, listDir } from '../../../_shared/bucket.js';
import { getShareToken } from '../../../_shared/auth.js';
import { getShare, isShareExpired } from '../../../_shared/share.js';
import { normalizeUserPath } from '../../../_shared/validation.js';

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
  const checked = normalizeUserPath(url.searchParams.get('path') || '', { allowEmpty: true, directory: true });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const rel = checked.value;
  const abs = rel ? base + rel : base;
  if (abs !== base && !abs.startsWith(base)) return json({ error: '路径越界' }, 400);

  const cursor = url.searchParams.get('cursor') || undefined;
  const { files, folders, cursor: nextCursor, truncated } = await listDir(env.BUCKET, abs, { cursor, limit: 500 });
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
    cursor: nextCursor,
    truncated,
  });
}
