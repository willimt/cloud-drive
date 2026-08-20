// 写操作：上传（直传/分片）、新建文件夹、删除、移动/重命名（均需登录）
import { json, parsePath, deletePrefix, copyObject } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';
import {
  normalizeUserPath,
  visiblePathExists,
  userPathExists,
  nextAvailableUploadPath,
} from '../_shared/validation.js';
import {
  validMoveId,
  getMoveOperation,
  createMoveOperation,
  processMoveBatch,
  acknowledgeMoveOperation,
} from '../_shared/move.js';

export async function onRequestPut(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);

  // 分片上传：上传单个分片
  if (url.searchParams.has('uploadId') && url.searchParams.has('partNumber')) {
    const checked = normalizeUserPath(parsePath(request), { directory: false });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const path = checked.value;
    const uploadId = url.searchParams.get('uploadId');
    const partNumber = parseInt(url.searchParams.get('partNumber'), 10);
    if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      return json({ error: '分片参数错误' }, 400);
    }
    const upload = env.BUCKET.resumeMultipartUpload(path, uploadId);
    const part = await upload.uploadPart(partNumber, request.body);
    return new Response(null, { status: 200, headers: { etag: part.etag } });
  }

  // 新建文件夹
  if (url.searchParams.get('op') === 'mkdir') {
    const checked = normalizeUserPath(parsePath(request), { directory: true });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const path = checked.value;
    if (await visiblePathExists(env.BUCKET, path)) return json({ error: '同名文件或文件夹已存在' }, 409);
    const key = path + '_$folder$';
    await env.BUCKET.put(key, new Uint8Array(0));
    return json({ ok: true });
  }

  // 直传（小文件）
  const checked = normalizeUserPath(parsePath(request), { directory: false });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const requestedPath = checked.value;
  const path = await nextAvailableUploadPath(env.BUCKET, requestedPath);
  const contentType = request.headers.get('content-type') || 'application/octet-stream';
  const obj = await env.BUCKET.put(path, request.body, { httpMetadata: { contentType } });
  return json({ key: obj.key, size: obj.size, renamedFrom: path === requestedPath ? null : requestedPath });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);

  // 初始化分片上传
  if (url.searchParams.has('uploads')) {
    const checked = normalizeUserPath(parsePath(request), { directory: false });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const requestedPath = checked.value;
    const path = await nextAvailableUploadPath(env.BUCKET, requestedPath);
    const contentType = request.headers.get('x-content-type') || 'application/octet-stream';
    const upload = await env.BUCKET.createMultipartUpload(path, { httpMetadata: { contentType } });
    return json({
      key: upload.key,
      uploadId: upload.uploadId,
      renamedFrom: path === requestedPath ? null : requestedPath,
    });
  }

  // 完成分片上传
  if (url.searchParams.has('uploadId')) {
    const checked = normalizeUserPath(parsePath(request), { directory: false });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const path = checked.value;
    const uploadId = url.searchParams.get('uploadId');
    if (!uploadId) return json({ error: '缺少 uploadId' }, 400);
    const upload = env.BUCKET.resumeMultipartUpload(path, uploadId);
    if (await visiblePathExists(env.BUCKET, path)) {
      await upload.abort();
      return json({ error: '同名文件或文件夹已存在' }, 409);
    }
    const body = await request.json();
    if (!Array.isArray(body.parts) || !body.parts.length) return json({ error: '缺少上传分片' }, 400);
    const obj = await upload.complete(body.parts);
    return json({ key: obj.key, etag: obj.httpEtag });
  }

  // 移动 / 重命名
  if (url.searchParams.get('op') === 'move') {
    const body = await request.json();
    const moveId = String(body.moveId || '');
    if (moveId && !validMoveId(moveId)) return json({ error: '移动任务 ID 无效' }, 400);
    if (body.ack) {
      if (!moveId) return json({ error: '缺少移动任务 ID' }, 400);
      await acknowledgeMoveOperation(env.BUCKET, moveId);
      return json({ ok: true, done: true });
    }

    const existingOperation = moveId ? await getMoveOperation(env.BUCKET, moveId) : null;
    if (existingOperation) {
      if (body.from && body.from !== existingOperation.from) return json({ error: '移动任务源路径不匹配' }, 409);
      if (body.to && body.to !== existingOperation.to) return json({ error: '移动任务目标路径不匹配' }, 409);
      const operation = await processMoveBatch(env.BUCKET, existingOperation);
      return json({ ok: true, done: operation.done, moveId: operation.id, moved: operation.moved });
    }

    const rawFrom = String(body.from || '').replace(/^\/+/, '');
    const rawTo = String(body.to || '').replace(/^\/+/, '');
    const isFolder = rawFrom.endsWith('/');
    const fromChecked = normalizeUserPath(rawFrom, { directory: isFolder });
    const toChecked = normalizeUserPath(rawTo, { directory: isFolder });
    if (!fromChecked.ok) return json({ error: fromChecked.error }, 400);
    if (!toChecked.ok) return json({ error: toChecked.error }, 400);
    const from = fromChecked.value;
    const to = toChecked.value;
    if (from === to) return json({ error: '源路径和目标路径相同' }, 400);
    if (isFolder && to.startsWith(from)) return json({ error: '不能移动到自身或其子目录' }, 400);
    if (!(await userPathExists(env.BUCKET, from, isFolder))) return json({ error: '源文件或文件夹不存在' }, 404);
    if (await visiblePathExists(env.BUCKET, to)) return json({ error: '目标位置已有同名文件或文件夹' }, 409);
    if (isFolder) {
      if (!moveId) return json({ error: '文件夹移动缺少任务 ID' }, 400);
      const operation = await createMoveOperation(env.BUCKET, moveId, from, to);
      const processed = await processMoveBatch(env.BUCKET, operation);
      return json({ ok: true, done: processed.done, moveId: processed.id, moved: processed.moved });
    } else {
      await copyObject(env.BUCKET, from, to);
      await env.BUCKET.delete(from);
    }
    return json({ ok: true, done: true });
  }

  return json({ error: '未知操作' }, 400);
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  const rawPath = parsePath(request);

  // 上传失败时显式清理未完成的 multipart upload。
  if (url.searchParams.has('uploadId')) {
    const checked = normalizeUserPath(rawPath, { directory: false });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const uploadId = url.searchParams.get('uploadId');
    if (!uploadId) return json({ error: '缺少 uploadId' }, 400);
    await env.BUCKET.resumeMultipartUpload(checked.value, uploadId).abort();
    return json({ ok: true });
  }

  const isFolder = rawPath.endsWith('/');
  const checked = normalizeUserPath(rawPath, { directory: isFolder });
  if (!checked.ok) return json({ error: checked.error === '路径不能为空' ? '不能删除根目录' : checked.error }, 400);
  const path = checked.value;
  if (!(await userPathExists(env.BUCKET, path, isFolder))) return json({ error: '文件或文件夹不存在' }, 404);

  if (isFolder) {
    await deletePrefix(env.BUCKET, path);
  } else {
    await env.BUCKET.delete(path);
  }
  return json({ ok: true });
}
