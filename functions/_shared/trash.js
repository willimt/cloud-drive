import { SYSTEM } from './bucket.js';
import { mapWithConcurrency } from './concurrency.js';

export function trashRecordKey(id) {
  return SYSTEM + 'trash/records/' + id + '.json';
}

export function trashDataRoot(id) {
  return SYSTEM + 'trash/data/' + id + '/';
}

export async function getTrashRecord(bucket, id) {
  try {
    const obj = await bucket.get(trashRecordKey(id));
    return obj ? JSON.parse(await obj.text()) : null;
  } catch (e) {
    return null;
  }
}

export async function putTrashRecord(bucket, record) {
  record.updatedAt = Date.now();
  await bucket.put(trashRecordKey(record.id), JSON.stringify(record), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function deleteTrashRecord(bucket, id) {
  await bucket.delete(trashRecordKey(id));
}

export async function listTrashRecordsPage(bucket, cursor, limit = 100) {
  const pageLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const listed = await bucket.list({
    prefix: SYSTEM + 'trash/records/',
    cursor: cursor || undefined,
    limit: pageLimit,
  });
  const loaded = await mapWithConcurrency(listed.objects || [], 6, async (item) => {
      try {
        const object = await bucket.get(item.key);
        return object ? JSON.parse(await object.text()) : null;
      } catch (e) {
        return null;
      }
  });
  return {
    items: loaded.filter(Boolean).sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)),
    cursor: listed.truncated ? listed.cursor : null,
  };
}

export async function listTrashRecords(bucket) {
  const records = [];
  let cursor = null;
  do {
    const page = await listTrashRecordsPage(bucket, cursor, 100);
    records.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return records.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}
