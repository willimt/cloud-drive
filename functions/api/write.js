// 写操作：上传（直传/分片）、新建文件夹、删除、移动/重命名（均需登录）
import {
  json,
  parsePath,
  deletePrefix,
  putObjectIfAbsent,
} from '../_shared/bucket.js';
import { getOwnerSession, randomHex } from '../_shared/auth.js';
import {
  normalizeUserPath,
  visiblePathExists,
  userPathExists,
  numberedUploadPath,
} from '../_shared/validation.js';
import {
  hasBlockingAncestor,
  reservePath,
  reservePaths,
  validateReservation,
  releasePath,
  releasePaths,
} from '../_shared/reservation.js';
import {
  validMoveId,
  getMoveOperation,
  createMoveOperation,
  processMoveBatch,
  acknowledgeMoveOperation,
} from '../_shared/move.js';

const MAX_NAME_ATTEMPTS = 100;
const MAX_DIRECT_UPLOAD_BYTES = 32 * 1024 * 1024;

async function readBodyWithLimit(request, limit) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch (error) {}
      throw Object.assign(new Error('直传文件超过 32 MB，请使用分片上传'), { code: 'DIRECT_TOO_LARGE' });
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function reserveUploadPath(bucket, requestedPath, reservationId) {
  if (await hasBlockingAncestor(bucket, requestedPath, reservationId)) {
    throw Object.assign(new Error('目标目录正在移动或恢复，请稍后重试'), { code: 'PATH_BUSY' });
  }
  for (let number = 0; number < MAX_NAME_ATTEMPTS; number += 1) {
    const candidate = numberedUploadPath(requestedPath, number);
    if (await visiblePathExists(bucket, candidate)) continue;
    if (!(await reservePath(bucket, candidate, reservationId))) continue;
    if (!(await visiblePathExists(bucket, candidate))) return candidate;
    await releasePath(bucket, candidate, reservationId);
  }
  throw Object.assign(new Error('同名文件过多，无法生成可用文件名'), { code: 'NAME_EXHAUSTED' });
}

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
    const reservationId = url.searchParams.get('reservationId');
    const partNumber = parseInt(url.searchParams.get('partNumber'), 10);
    if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      return json({ error: '分片参数错误' }, 400);
    }
    if (!reservationId || !(await validateReservation(env.BUCKET, path, reservationId))) {
      return json({ error: '上传文件名预留已失效，请重新上传' }, 409);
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
    const reservationId = 'mkdir-' + randomHex(12);
    if (!(await reservePath(env.BUCKET, path, reservationId))) return json({ error: '该名称正在被其他操作使用' }, 409);
    try {
      if (await visiblePathExists(env.BUCKET, path)) return json({ error: '同名文件或文件夹已存在' }, 409);
      const key = path + '_$folder$';
      const created = await putObjectIfAbsent(env.BUCKET, key, new Uint8Array(0));
      if (!created) return json({ error: '同名文件夹已存在' }, 409);
      return json({ ok: true });
    } finally {
      await releasePath(env.BUCKET, path, reservationId);
    }
  }

  // 直传（小文件）
  const checked = normalizeUserPath(parsePath(request), { directory: false });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const requestedPath = checked.value;
  const contentType = request.headers.get('content-type') || 'application/octet-stream';
  // 条件写失败后需要重用请求体尝试下一个数字后缀，因此小文件在此缓冲。
  let body = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const reservationId = 'upload-' + randomHex(12);
    let path;
    try {
      path = await reserveUploadPath(env.BUCKET, requestedPath, reservationId);
      if (!body) body = await readBodyWithLimit(request, MAX_DIRECT_UPLOAD_BYTES);
      const obj = await putObjectIfAbsent(env.BUCKET, path, body, {
        httpMetadata: { contentType },
        customMetadata: { fdUploadedAt: String(Date.now()) },
      });
      if (obj) {
        return json({ key: obj.key, size: obj.size, renamedFrom: path === requestedPath ? null : requestedPath });
      }
    } catch (error) {
      if (error && error.code === 'PATH_BUSY') return json({ error: error.message }, 409);
      if (error && error.code === 'NAME_EXHAUSTED') return json({ error: error.message }, 409);
      if (error && error.code === 'DIRECT_TOO_LARGE') return json({ error: error.message }, 413);
      throw error;
    } finally {
      if (path) await releasePath(env.BUCKET, path, reservationId);
    }
  }
  return json({ error: '同名文件并发上传过多，请重试' }, 409);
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
    const reservationId = 'multipart-' + randomHex(12);
    let path;
    try {
      path = await reserveUploadPath(env.BUCKET, requestedPath, reservationId);
    } catch (error) {
      return json({ error: error.message }, 409);
    }
    const contentType = request.headers.get('x-content-type') || 'application/octet-stream';
    try {
      const upload = await env.BUCKET.createMultipartUpload(path, {
        httpMetadata: { contentType },
        customMetadata: { fdUploadedAt: String(Date.now()) },
      });
      return json({
        key: upload.key,
        uploadId: upload.uploadId,
        reservationId,
        renamedFrom: path === requestedPath ? null : requestedPath,
      });
    } catch (error) {
      await releasePath(env.BUCKET, path, reservationId);
      throw error;
    }
  }

  // 完成分片上传
  if (url.searchParams.has('uploadId')) {
    const checked = normalizeUserPath(parsePath(request), { directory: false });
    if (!checked.ok) return json({ error: checked.error }, 400);
    const path = checked.value;
    const uploadId = url.searchParams.get('uploadId');
    const reservationId = url.searchParams.get('reservationId');
    if (!uploadId) return json({ error: '缺少 uploadId' }, 400);
    if (!reservationId || !(await validateReservation(env.BUCKET, path, reservationId))) {
      return json({ error: '上传文件名预留已失效，请重新上传' }, 409);
    }
    const upload = env.BUCKET.resumeMultipartUpload(path, uploadId);
    if (await visiblePathExists(env.BUCKET, path)) {
      await upload.abort();
      await releasePath(env.BUCKET, path, reservationId);
      return json({ error: '同名文件或文件夹已存在' }, 409);
    }
    const body = await request.json();
    if (!Array.isArray(body.parts) || !body.parts.length) return json({ error: '缺少上传分片' }, 400);
    const obj = await upload.complete(body.parts);
    await releasePath(env.BUCKET, path, reservationId);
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
      let operation;
      try {
        operation = await processMoveBatch(env.BUCKET, existingOperation);
      } catch (error) {
        if (error && (error.code === 'DESTINATION_CONFLICT' || error.code === 'PATH_BUSY')) return json({ error: error.message }, 409);
        throw error;
      }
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
    if (isFolder) {
      if (!(await userPathExists(env.BUCKET, from, true))) return json({ error: '源文件或文件夹不存在' }, 404);
      if (await visiblePathExists(env.BUCKET, to)) return json({ error: '目标位置已有同名文件或文件夹' }, 409);
      if (!moveId) return json({ error: '文件夹移动缺少任务 ID' }, 400);
      const operation = await createMoveOperation(env.BUCKET, moveId, from, to);
      let processed;
      try {
        processed = await processMoveBatch(env.BUCKET, operation);
      } catch (error) {
        if (error && (error.code === 'DESTINATION_CONFLICT' || error.code === 'PATH_BUSY')) return json({ error: error.message }, 409);
        throw error;
      }
      return json({ ok: true, done: processed.done, moveId: processed.id, moved: processed.moved });
    } else {
      const fileReservationId = 'move-' + (moveId || randomHex(12));
      if (!(await reservePaths(env.BUCKET, [from, to], fileReservationId))) {
        return json({ error: '源路径或目标路径正在被其他操作处理' }, 409);
      }
      try {
        // These independent R2 reads used to run serially (and several were
        // duplicated). Running them together removes most rename setup delay.
        const [source, existing, folderListing] = await Promise.all([
          env.BUCKET.get(from),
          env.BUCKET.head(to),
          env.BUCKET.list({ prefix: to.replace(/\/+$/, '') + '/', limit: 1 }),
        ]);
        const metadata = existing && existing.customMetadata;
        const sameCompletedCopy = !!(
          moveId && metadata && metadata.fdMoveId === moveId && metadata.fdMoveSource === from
        );
        if (!source) {
          if (sameCompletedCopy) return json({ ok: true, done: true, moveId, moved: 1 });
          return json({ error: '源文件或文件夹不存在' }, 404);
        }
        const cancelSource = async () => {
          if (source.body && typeof source.body.cancel === 'function') {
            try { await source.body.cancel(); } catch (error) {}
          }
        };
        const folderExists = !!(
          (folderListing.objects && folderListing.objects.length) ||
          (folderListing.delimitedPrefixes && folderListing.delimitedPrefixes.length)
        );
        if ((existing && !sameCompletedCopy) || folderExists) {
          await cancelSource();
          return json({ error: '目标位置已有同名文件或文件夹' }, 409);
        }
        if (sameCompletedCopy) {
          await cancelSource();
          await env.BUCKET.delete(from);
          return json({ ok: true, done: true, moveId, moved: 1 });
        }
        const copied = await putObjectIfAbsent(env.BUCKET, to, source.body, {
          httpMetadata: source.httpMetadata,
          customMetadata: Object.assign({}, source.customMetadata || {}, moveId ? {
            fdMoveId: moveId,
            fdMoveSource: from,
          } : {}),
        });
        if (!copied) {
          await cancelSource();
          const raced = await env.BUCKET.head(to);
          const racedMetadata = raced && raced.customMetadata;
          const sameRacedCopy = moveId && racedMetadata && racedMetadata.fdMoveId === moveId && racedMetadata.fdMoveSource === from;
          if (!sameRacedCopy) {
            return json({ error: '目标位置已被其他操作占用，未覆盖原文件' }, 409);
          }
        }
        await env.BUCKET.delete(from);
      } finally {
        await releasePaths(env.BUCKET, [from, to], fileReservationId);
      }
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
    const reservationId = url.searchParams.get('reservationId');
    if (!uploadId) return json({ error: '缺少 uploadId' }, 400);
    await env.BUCKET.resumeMultipartUpload(checked.value, uploadId).abort();
    if (reservationId) await releasePath(env.BUCKET, checked.value, reservationId);
    return json({ ok: true });
  }

  const isFolder = rawPath.endsWith('/');
  const checked = normalizeUserPath(rawPath, { directory: isFolder });
  if (!checked.ok) return json({ error: checked.error === '路径不能为空' ? '不能删除根目录' : checked.error }, 400);
  const path = checked.value;
  const reservationId = 'delete-' + randomHex(12);
  if (!(await reservePath(env.BUCKET, path, reservationId))) {
    return json({ error: '该路径正在被其他操作处理' }, 409);
  }
  try {
    if (!(await userPathExists(env.BUCKET, path, isFolder))) return json({ error: '文件或文件夹不存在' }, 404);
    if (isFolder) {
      await deletePrefix(env.BUCKET, path);
    } else {
      await env.BUCKET.delete(path);
    }
    return json({ ok: true });
  } finally {
    await releasePath(env.BUCKET, path, reservationId);
  }
}
