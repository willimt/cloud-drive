import test from 'node:test';
import assert from 'node:assert/strict';
import { listDir, deletePrefix } from '../functions/_shared/bucket.js';
import {
  createMoveOperation,
  processMoveBatch,
  acknowledgeMoveOperation,
  getMoveOperation,
} from '../functions/_shared/move.js';
import { MockR2Bucket } from '../test-support/mock-r2.js';
import { reservePath, releasePath } from '../functions/_shared/reservation.js';

test('directory listing continues with an R2 cursor', async () => {
  const bucket = new MockR2Bucket();
  for (let i = 0; i < 5; i += 1) await bucket.put('page/file-' + i + '.txt', String(i));

  const first = await listDir(bucket, 'page/', { limit: 2 });
  const second = await listDir(bucket, 'page/', { limit: 2, cursor: first.cursor });
  const third = await listDir(bucket, 'page/', { limit: 2, cursor: second.cursor });

  assert.equal(first.files.length, 2);
  assert.equal(second.files.length, 2);
  assert.equal(third.files.length, 1);
  assert.equal(first.truncated, true);
  assert.equal(third.truncated, false);
});

test('recursive delete uses R2 batch deletion', async () => {
  const bucket = new MockR2Bucket();
  for (let i = 0; i < 1205; i += 1) await bucket.put('trash/file-' + i, 'x');
  await deletePrefix(bucket, 'trash/');
  assert.equal((await bucket.list({ prefix: 'trash/' })).objects.length, 0);
  assert.equal(bucket.deleteCalls.length, 2);
  assert.equal(bucket.deleteCalls[0].length, 1000);
  assert.equal(bucket.deleteCalls[1].length, 205);
});

test('large folder move progresses in resumable batches', async () => {
  const bucket = new MockR2Bucket();
  for (let i = 0; i < 205; i += 1) await bucket.put('source/file-' + i, String(i));
  let operation = await createMoveOperation(bucket, 'move-test-1234', 'source/', 'target/');

  operation = await processMoveBatch(bucket, operation);
  assert.equal(operation.done, false);
  assert.equal(operation.moved, 100);
  operation = await processMoveBatch(bucket, operation);
  operation = await processMoveBatch(bucket, operation);

  assert.equal(operation.done, true);
  assert.equal(operation.moved, 205);
  assert.equal((await bucket.list({ prefix: 'source/' })).objects.length, 0);
  assert.equal((await bucket.list({ prefix: 'target/' })).objects.length, 205);
  assert.equal((await getMoveOperation(bucket, operation.id)).done, true);
  await acknowledgeMoveOperation(bucket, operation.id);
  assert.equal(await getMoveOperation(bucket, operation.id), null);
});

test('folder moves reserve both trees against concurrent child writes', async () => {
  const bucket = new MockR2Bucket();
  for (let i = 0; i < 101; i += 1) await bucket.put('source/file-' + i, String(i));
  let operation = await createMoveOperation(bucket, 'move-reserve-1234', 'source/', 'target/');
  operation = await processMoveBatch(bucket, operation);
  assert.equal(operation.done, false);
  assert.equal(await reservePath(bucket, 'source/new.txt', 'other-upload'), false);
  assert.equal(await reservePath(bucket, 'target/new.txt', 'other-upload'), false);
  operation = await processMoveBatch(bucket, operation);
  assert.equal(operation.done, true);
  assert.equal(await reservePath(bucket, 'target/new.txt', 'other-upload'), true);
  await releasePath(bucket, 'target/new.txt', 'other-upload');
});

test('folder move copies several R2 objects concurrently without exceeding its limit', async () => {
  class DelayedBucket extends MockR2Bucket {
    constructor() {
      super();
      this.activeGets = 0;
      this.maxActiveGets = 0;
    }

    async get(key, options) {
      if (!key.startsWith('source/')) return super.get(key, options);
      this.activeGets += 1;
      this.maxActiveGets = Math.max(this.maxActiveGets, this.activeGets);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const object = await super.get(key, options);
      this.activeGets -= 1;
      return object;
    }
  }

  const bucket = new DelayedBucket();
  for (let i = 0; i < 12; i += 1) await bucket.put('source/file-' + i, String(i));
  const operation = await createMoveOperation(bucket, 'move-concurrent-1234', 'source/', 'target/');
  const result = await processMoveBatch(bucket, operation);

  assert.equal(result.done, true);
  assert.equal(result.moved, 12);
  assert.equal(bucket.maxActiveGets, 4);
  assert.equal((await bucket.list({ prefix: 'target/' })).objects.length, 12);
});
