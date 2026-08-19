// 写操作：上传（直传/分片）、新建文件夹、删除、移动/重命名（均需登录）
import { json, parsePath, deletePrefix, movePrefix, copyObject } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';

export async function onRequestPut(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);

  // 分片上传：上传单个分片
  if (url.searchParams.has('uploadId') && url.searchParams.has('partNumber')) {
    const path = parsePath(request);
    const uploadId = url.searchParams.get('uploadId');
    const partNumber = parseInt(url.searchParams.get('partNumber'), 10);
    const upload = env.BUCKET.resumeMultipartUpload(path, uploadId);
    const part = await upload.uploadPart(partNumber, request.body);
    return new Response(null, { status: 200, headers: { etag: part.etag } });
  }

  // 新建文件夹
  if (url.searchParams.get('op') === 'mkdir') {
    const path = parsePath(request);
    const key = path.endsWith('/') ? path + '_$folder$' : path + '/_$folder$';
    await env.BUCKET.put(key, new Uint8Array(0));
    return json({ ok: true });
  }

  // 直传（小文件）
  const path = parsePath(request);
  const contentType = request.headers.get('content-type') || 'application/octet-stream';
  const obj = await env.BUCKET.put(path, request.body, { httpMetadata: { contentType } });
  return json({ key: obj.key, size: obj.size });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);

  // 初始化分片上传
  if (url.searchParams.has('uploads')) {
    const path = parsePath(request);
    const contentType = request.headers.get('x-content-type') || 'application/octet-stream';
    const upload = await env.BUCKET.createMultipartUpload(path, { httpMetadata: { contentType } });
    return json({ key: upload.key, uploadId: upload.uploadId });
  }

  // 完成分片上传
  if (url.searchParams.has('uploadId')) {
    const path = parsePath(request);
    const uploadId = url.searchParams.get('uploadId');
    const upload = env.BUCKET.resumeMultipartUpload(path, uploadId);
    const body = await request.json();
    const obj = await upload.complete(body.parts);
    return json({ key: obj.key, etag: obj.httpEtag });
  }

  // 移动 / 重命名
  if (url.searchParams.get('op') === 'move') {
    const body = await request.json();
    const from = String(body.from || '').replace(/^\/+/, '');
    const to = String(body.to || '').replace(/^\/+/, '');
    if (!from || !to || from === to) return json({ error: '参数错误' }, 400);
    if (from.endsWith('/') && to.startsWith(from)) return json({ error: '不能移动到自身或其子目录' }, 400);
    if (from.endsWith('/')) {
      await movePrefix(env.BUCKET, from, to);
    } else {
      await copyObject(env.BUCKET, from, to);
      await env.BUCKET.delete(from);
    }
    return json({ ok: true });
  }

  return json({ error: '未知操作' }, 400);
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const path = parsePath(request);
  if (!path) return json({ error: '不能删除根目录' }, 400);

  if (path.endsWith('/')) {
    await deletePrefix(env.BUCKET, path);
  } else {
    await env.BUCKET.delete(path);
  }
  return json({ ok: true });
}
