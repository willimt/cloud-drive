import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUserPath, visiblePathExists, nextAvailableUploadPath } from '../functions/_shared/validation.js';
import { MockR2Bucket } from '../test-support/mock-r2.js';

test('normalizes ordinary file and directory paths', () => {
  assert.deepEqual(normalizeUserPath('/photos/2026', { directory: true }), { ok: true, value: 'photos/2026/' });
  assert.deepEqual(normalizeUserPath('photos/a.jpg', { directory: false }), { ok: true, value: 'photos/a.jpg' });
  assert.deepEqual(normalizeUserPath('', { allowEmpty: true, directory: true }), { ok: true, value: '' });
});

test('rejects reserved and malformed user paths', () => {
  assert.equal(normalizeUserPath('_$system$/shares/x.json', { directory: false }).ok, false);
  assert.equal(normalizeUserPath('photos/_$folder$', { directory: false }).ok, false);
  assert.equal(normalizeUserPath('photos/../secret', { directory: false }).ok, false);
  assert.equal(normalizeUserPath('photos\\secret', { directory: false }).ok, false);
});

test('detects either a file or folder at the same visible path', async () => {
  const bucket = new MockR2Bucket();
  await bucket.put('docs/_$folder$', '');
  await bucket.put('photo.jpg', 'data');
  assert.equal(await visiblePathExists(bucket, 'docs/'), true);
  assert.equal(await visiblePathExists(bucket, 'photo.jpg'), true);
  assert.equal(await visiblePathExists(bucket, 'missing'), false);
});

test('keeps the extension while selecting the next numeric upload suffix', async () => {
  const bucket = new MockR2Bucket();
  await bucket.put('docs/report.pdf', 'first');
  await bucket.put('docs/report (1).pdf', 'second');
  assert.equal(await nextAvailableUploadPath(bucket, 'docs/report.pdf'), 'docs/report (2).pdf');
});
