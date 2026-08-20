// 可续传的文件夹移动任务。任务记录保存在系统目录，避免单次请求耗尽子请求额度。
import { SYSTEM, copyObject } from './bucket.js';

const BATCH_SIZE = 100;

function operationKey(id) {
  return SYSTEM + 'moves/' + id + '.json';
}

export function validMoveId(id) {
  return /^[a-zA-Z0-9-]{8,80}$/.test(String(id || ''));
}

export async function getMoveOperation(bucket, id) {
  try {
    const obj = await bucket.get(operationKey(id));
    return obj ? JSON.parse(await obj.text()) : null;
  } catch (e) {
    return null;
  }
}

export async function createMoveOperation(bucket, id, from, to) {
  const operation = {
    id,
    from,
    to,
    moved: 0,
    done: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await putMoveOperation(bucket, operation);
  return operation;
}

async function putMoveOperation(bucket, operation) {
  operation.updatedAt = Date.now();
  await bucket.put(operationKey(operation.id), JSON.stringify(operation), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function processMoveBatch(bucket, operation) {
  if (operation.done) return operation;

  const listed = await bucket.list({ prefix: operation.from, limit: BATCH_SIZE });
  const objects = listed.objects || [];
  if (!objects.length) {
    operation.done = true;
    await putMoveOperation(bucket, operation);
    return operation;
  }

  for (const object of objects) {
    const relative = object.key.slice(operation.from.length);
    await copyObject(bucket, object.key, operation.to + relative);
    await bucket.delete(object.key);
    operation.moved += 1;
  }

  operation.done = !listed.truncated;
  await putMoveOperation(bucket, operation);
  return operation;
}

export async function acknowledgeMoveOperation(bucket, id) {
  await bucket.delete(operationKey(id));
}

export const moveBatchSize = BATCH_SIZE;
