import { json } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';
import { normalizeUserPath } from '../_shared/validation.js';

const MAX_IMAGE_BINDING_BYTES = 20 * 1024 * 1024;

function placeholder() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">' +
    '<rect width="320" height="240" rx="18" fill="#eef2f7"/>' +
    '<path d="M70 178l58-64 38 40 27-30 57 54H70z" fill="#9aa7b8"/>' +
    '<circle cx="214" cy="78" r="20" fill="#c1cad6"/></svg>';
  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!(await getOwnerSession(request, env))) return json({ error: '未登录' }, 401);
  const url = new URL(request.url);
  const checked = normalizeUserPath(url.searchParams.get('path') || '', { directory: false });
  if (!checked.ok) return json({ error: checked.error }, 400);

  const head = await env.BUCKET.head(checked.value);
  if (!head) return new Response('文件不存在', { status: 404 });
  const contentType = (head.httpMetadata && head.httpMetadata.contentType) || '';
  if (!contentType.startsWith('image/')) return json({ error: '不是图片文件' }, 415);
  if (!env.IMAGES || head.size > MAX_IMAGE_BINDING_BYTES) return placeholder();

  const object = await env.BUCKET.get(checked.value);
  if (!object) return new Response('文件不存在', { status: 404 });
  try {
    const transformed = (
      await env.IMAGES.input(object.body)
        .transform({ width: 480, height: 360, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 75, anim: false })
    ).response();
    const headers = new Headers(transformed.headers);
    headers.set('Cache-Control', 'private, max-age=86400');
    headers.set('Vary', 'Cookie');
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(transformed.body, { status: transformed.status, headers });
  } catch (error) {
    console.warn('Thumbnail transformation failed', { path: checked.value, message: error && error.message });
    return placeholder();
  }
}
