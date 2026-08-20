// 回收站：软删除、分批恢复、永久清理。
import { json, copyObject, deletePrefix } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';
import { normalizeUserPath, userPathExists, visiblePathExists } from '../_shared/validation.js';
import {
  validMoveId,
  getMoveOperation,
  createMoveOperation,
  processMoveBatch,
  acknowledgeMoveOperation,
} from '../_shared/move.js';
import {
  trashDataRoot,
  getTrashRecord,
  putTrashRecord,
  deleteTrashRecord,
  listTrashRecords,
} from '../_shared/trash.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!(await getOwnerSession(request, env))) return json({ error: '未登录' }, 401);
  return json(await listTrashRecords(env.BUCKET));
}

async function moveToTrash(bucket, record) {
  if (!record.isFolder) {
    const sourceExists = await userPathExists(bucket, record.originalPath, false);
    const targetExists = await userPathExists(bucket, record.dataPath, false);
    if (sourceExists) {
      await copyObject(bucket, record.originalPath, record.dataPath);
      await bucket.delete(record.originalPath);
    } else if (!targetExists) {
      throw new Error('待删除文件已不存在');
    }
    record.status = 'ready';
    await putTrashRecord(bucket, record);
    return { done: true, moved: 1 };
  }

  const moveId = 'trash-' + record.id;
  let operation = await getMoveOperation(bucket, moveId);
  if (!operation) operation = await createMoveOperation(bucket, moveId, record.originalPath, record.dataPath);
  operation = await processMoveBatch(bucket, operation);
  if (operation.done) {
    record.status = 'ready';
    await putTrashRecord(bucket, record);
    await acknowledgeMoveOperation(bucket, moveId);
  }
  return { done: operation.done, moved: operation.moved };
}

async function restoreFromTrash(bucket, record, operationId) {
  if (record.status !== 'ready') return { error: '该项目仍在移入回收站', status: 409 };

  if (!record.isFolder) {
    if (await visiblePathExists(bucket, record.originalPath)) {
      return { error: '原位置已有同名文件或文件夹，请先处理冲突', status: 409 };
    }
    if (!(await userPathExists(bucket, record.dataPath, false))) return { error: '回收站文件不存在', status: 404 };
    await copyObject(bucket, record.dataPath, record.originalPath);
    await bucket.delete(record.dataPath);
    await deleteTrashRecord(bucket, record.id);
    return { done: true, moved: 1 };
  }

  const moveId = 'restore-' + operationId;
  let operation = await getMoveOperation(bucket, moveId);
  if (!operation) {
    if (await visiblePathExists(bucket, record.originalPath)) {
      return { error: '原位置已有同名文件或文件夹，请先处理冲突', status: 409 };
    }
    operation = await createMoveOperation(bucket, moveId, record.dataPath, record.originalPath);
  }
  operation = await processMoveBatch(bucket, operation);
  if (operation.done) {
    await deleteTrashRecord(bucket, record.id);
    await acknowledgeMoveOperation(bucket, moveId);
  }
  return { done: operation.done, moved: operation.moved };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!(await getOwnerSession(request, env))) return json({ error: '未登录' }, 401);
  const body = await request.json();

  if (body.op === 'restore') {
    const id = String(body.id || '');
    const operationId = String(body.operationId || '');
    if (!validMoveId(id) || !validMoveId(operationId)) return json({ error: '回收站参数无效' }, 400);
    const record = await getTrashRecord(env.BUCKET, id);
    if (!record) return json({ error: '回收站项目不存在' }, 404);
    const result = await restoreFromTrash(env.BUCKET, record, operationId);
    if (result.error) return json({ error: result.error }, result.status);
    return json({ ok: true, done: result.done, moved: result.moved });
  }

  const id = String(body.trashId || '');
  if (!validMoveId(id)) return json({ error: '回收站任务 ID 无效' }, 400);
  let record = await getTrashRecord(env.BUCKET, id);
  if (!record) {
    const isFolder = !!body.isFolder || String(body.path || '').endsWith('/');
    const checked = normalizeUserPath(body.path, { directory: isFolder });
    if (!checked.ok) return json({ error: checked.error }, 400);
    if (!(await userPathExists(env.BUCKET, checked.value, isFolder))) {
      return json({ error: '文件或文件夹不存在' }, 404);
    }
    const root = trashDataRoot(id);
    record = {
      id,
      originalPath: checked.value,
      isFolder,
      name: checked.value.replace(/\/+$/, '').split('/').pop(),
      deletedAt: Date.now(),
      status: 'moving',
      dataPath: isFolder ? root + 'contents/' : root + 'file',
    };
    await putTrashRecord(env.BUCKET, record);
  }

  if (record.status === 'ready') return json({ ok: true, done: true, moved: 0, id: record.id });
  const result = await moveToTrash(env.BUCKET, record);
  return json({ ok: true, done: result.done, moved: result.moved, id: record.id });
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  if (!(await getOwnerSession(request, env))) return json({ error: '未登录' }, 401);
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!validMoveId(id)) return json({ error: '回收站项目 ID 无效' }, 400);
  const record = await getTrashRecord(env.BUCKET, id);
  if (!record) return json({ error: '回收站项目不存在' }, 404);
  if (record.status !== 'ready') return json({ error: '项目仍在处理中，暂时不能永久删除' }, 409);
  await deletePrefix(env.BUCKET, trashDataRoot(id));
  await deleteTrashRecord(env.BUCKET, id);
  return json({ ok: true });
}
