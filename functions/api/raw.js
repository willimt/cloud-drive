// 下载 / 预览：管理员会话或分享会话均可访问，支持 Range（视频拖动进度）
import { parsePath, json } from '../_shared/bucket.js';
import { getOwnerSession, getShareToken } from '../_shared/auth.js';
import { getShare, isShareExpired } from '../_shared/share.js';
import { normalizeUserPath } from '../_shared/validation.js';

function parseRangeHeader(header, total) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  if (m[1] === '' && m[2] === '') return null;
  let start, end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!suffix) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
    if (start > end || start >= total) return null;
  }
  return { start, end };
}

async function isAllowed(request, env, path) {
  const owner = await getOwnerSession(request, env);
  if (owner) return true;

  const st = await getShareToken(request, env);
  if (!st) return false;
  const share = await getShare(env.BUCKET, st.sid);
  if (!share || isShareExpired(share)) return false;

  if (!share.isFolder) return share.path === path;
  const root = share.path.replace(/\/+$/, '');
  return path === root || path.startsWith(root + '/');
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

  const head = await env.BUCKET.head(path);
  if (!head) return new Response('文件不存在', { status: 404 });

  const headers = new Headers();
  headers.set('Content-Type', (head.httpMetadata && head.httpMetadata.contentType) || 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Vary', 'Cookie');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', thumbnail ? 'private, max-age=300, must-revalidate' : 'private, no-cache');
  const etag = head.httpEtag || head.etag;
  if (etag) headers.set('ETag', etag);
  if (head.uploaded) headers.set('Last-Modified', new Date(head.uploaded).toUTCString());
  const filename = path.split('/').filter(Boolean).pop() || 'file';
  headers.set(
    'Content-Disposition',
    dl ? "attachment; filename*=UTF-8''" + encodeURIComponent(filename) : 'inline'
  );

  const contentType = headers.get('Content-Type');
  if (!dl && (contentType === 'text/html' || contentType === 'image/svg+xml')) {
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  }

  if (!request.headers.get('range') && etag && request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRangeHeader(request.headers.get('range'), head.size);
  let status = 200;
  let obj;
  if (range) {
    obj = await env.BUCKET.get(path, { range: { offset: range.start, length: range.end - range.start + 1 } });
    status = 206;
    headers.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + head.size);
    headers.set('Content-Length', String(range.end - range.start + 1));
  } else {
    obj = await env.BUCKET.get(path);
    headers.set('Content-Length', String(head.size));
  }

  return new Response(obj.body, { status, headers });
}
