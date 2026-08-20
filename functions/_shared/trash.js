import { SYSTEM } from './bucket.js';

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

export async function listTrashRecords(bucket) {
  const records = [];
  let cursor;
  do {
    const listed = await bucket.list({ prefix: SYSTEM + 'trash/records/', cursor, limit: 1000 });
    for (const item of listed.objects || []) {
      try {
        const obj = await bucket.get(item.key);
        if (obj) records.push(JSON.parse(await obj.text()));
      } catch (e) {}
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return records.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}
