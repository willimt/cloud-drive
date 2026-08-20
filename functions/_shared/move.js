// 可续传的文件夹移动任务。任务记录保存在系统目录，避免单次请求耗尽子请求额度。
import { SYSTEM, copyObjectIfAbsent } from './bucket.js';
import { mapWithConcurrency } from './concurrency.js';
import { reservePaths, releasePaths } from './reservation.js';

const BATCH_SIZE = 100;
const COPY_CONCURRENCY = 4;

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

  operation.reservationId = operation.reservationId || 'move-' + operation.id;
  if (!(await reservePaths(bucket, [operation.from, operation.to], operation.reservationId))) {
    const error = new Error('源路径或目标路径正在被其他操作处理');
    error.code = 'PATH_BUSY';
    throw error;
  }

  const listed = await bucket.list({ prefix: operation.from, limit: BATCH_SIZE });
  const objects = listed.objects || [];
  if (!objects.length) {
    operation.done = true;
    await putMoveOperation(bucket, operation);
    await releasePaths(bucket, [operation.from, operation.to], operation.reservationId);
    return operation;
  }

  let movedThisBatch = 0;
  await mapWithConcurrency(objects, COPY_CONCURRENCY, async (object) => {
    const relative = object.key.slice(operation.from.length);
    const destination = operation.to + relative;
    const copied = await copyObjectIfAbsent(bucket, object.key, destination, {
      fdMoveId: operation.id,
      fdMoveSource: object.key,
    });
    if (!copied) {
      const existing = await bucket.head(destination);
      const metadata = existing && existing.customMetadata;
      if (metadata && metadata.fdMoveId === operation.id && metadata.fdMoveSource === object.key) {
        await bucket.delete(object.key);
        movedThisBatch += 1;
        return;
      }
      const error = new Error('目标中已存在「' + destination + '」，移动已暂停且未覆盖文件');
      error.code = 'DESTINATION_CONFLICT';
      throw error;
    }
    await bucket.delete(object.key);
    movedThisBatch += 1;
  });
  operation.moved += movedThisBatch;

  operation.done = !listed.truncated;
  await putMoveOperation(bucket, operation);
  if (operation.done) await releasePaths(bucket, [operation.from, operation.to], operation.reservationId);
  return operation;
}

export async function acknowledgeMoveOperation(bucket, id) {
  await bucket.delete(operationKey(id));
}

export const moveBatchSize = BATCH_SIZE;
