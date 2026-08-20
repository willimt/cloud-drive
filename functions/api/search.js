// 全盘搜索：按 R2 游标分段扫描，不加载系统对象。
import { json, SYSTEM } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';

const PAGE_SIZE = 1000;
const MAX_PAGES_PER_REQUEST = 5;
const MAX_RESULTS_PER_REQUEST = 500;

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  const query = (url.searchParams.get('q') || '').trim().toLowerCase();
  if (query.length < 2) return json({ error: '搜索关键词至少需要 2 个字符' }, 400);
  if (query.length > 100) return json({ error: '搜索关键词过长' }, 400);

  let cursor = url.searchParams.get('cursor') || undefined;
  let pages = 0;
  let scanned = 0;
  const files = [];
  const folders = new Set();

  do {
    const listed = await env.BUCKET.list({
      cursor,
      limit: PAGE_SIZE,
      include: ['httpMetadata', 'customMetadata'],
    });
    pages += 1;
    scanned += (listed.objects || []).length;

    for (const object of listed.objects || []) {
      if (object.key.startsWith(SYSTEM)) continue;
      const isMarker = object.key.endsWith('/_$folder$');
      const visibleKey = isMarker ? object.key.slice(0, -'_$folder$'.length) : object.key;
      const segments = visibleKey.split('/').filter(Boolean);

      for (let i = 0; i < segments.length - (isMarker ? 0 : 1); i += 1) {
        const folderPath = segments.slice(0, i + 1).join('/') + '/';
        if (folderPath.toLowerCase().includes(query)) folders.add(folderPath);
      }

      if (!isMarker && object.key.toLowerCase().includes(query)) {
        files.push({
          key: object.key,
          name: segments[segments.length - 1] || object.key,
          size: object.size,
          uploaded: object.uploaded,
          contentType: (object.httpMetadata && object.httpMetadata.contentType) || null,
        });
      }
    }

    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor && pages < MAX_PAGES_PER_REQUEST && files.length + folders.size < MAX_RESULTS_PER_REQUEST);

  return json({
    files,
    folders: Array.from(folders),
    cursor: cursor || null,
    done: !cursor,
    scanned,
  });
}
