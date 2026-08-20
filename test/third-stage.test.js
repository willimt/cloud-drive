import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../functions/_shared/auth.js';
import { SYSTEM } from '../functions/_shared/bucket.js';
import { onRequestGet as search } from '../functions/api/search.js';
import { onRequestGet as raw } from '../functions/api/raw.js';
import { onRequestGet as thumbnail } from '../functions/api/thumbnail.js';
import {
  onRequestGet as listTrash,
  onRequestPost as updateTrash,
  onRequestDelete as purgeTrash,
} from '../functions/api/trash.js';
import { MockR2Bucket } from '../test-support/mock-r2.js';

async function ownerCookie(env) {
  return 'fd_session=' + await signToken({ type: 'owner' }, env, 60_000);
}

test('global search finds nested files and excludes system objects', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket };
  await bucket.put('projects/cloud/notes.txt', 'notes', { httpMetadata: { contentType: 'text/plain' } });
  await bucket.put('photos/cloud.jpg', 'image', { httpMetadata: { contentType: 'image/jpeg' } });
  await bucket.put(SYSTEM + 'shares/cloud.json', 'secret');
  const response = await search({
    env,
    request: new Request('http://localhost/api/search?q=cloud', { headers: { Cookie: await ownerCookie(env) } }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.files.map((f) => f.key).sort(), ['photos/cloud.jpg', 'projects/cloud/notes.txt']);
  assert.ok(result.folders.includes('projects/cloud/'));
  assert.equal(result.files.some((f) => f.key.startsWith(SYSTEM)), false);
});

test('global search enforces its response result limit', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket };
  for (let i = 0; i < 250; i += 1) {
    await bucket.put('matches/cloud-' + String(i).padStart(3, '0') + '.txt', 'x');
  }
  const response = await search({
    env,
    request: new Request('http://localhost/api/search?q=cloud', { headers: { Cookie: await ownerCookie(env) } }),
  });
  const result = await response.json();
  assert.ok(result.files.length + result.folders.length <= 200);
  assert.ok(result.cursor);
});

test('authenticated thumbnails support private conditional caching', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket };
  await bucket.put('photo.jpg', 'image-data', { httpMetadata: { contentType: 'image/jpeg' } });
  const cookie = await ownerCookie(env);
  const first = await raw({
    env,
    request: new Request('http://localhost/api/raw?path=photo.jpg&thumb=1', { headers: { Cookie: cookie } }),
  });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('Cache-Control'), /private.*max-age=300/);
  const etag = first.headers.get('ETag');
  const cached = await raw({
    env,
    request: new Request('http://localhost/api/raw?path=photo.jpg&thumb=1', {
      headers: { Cookie: cookie, 'If-None-Match': etag },
    }),
  });
  assert.equal(cached.status, 304);
});

test('grid thumbnails use the Images binding instead of returning the full original', async () => {
  const bucket = new MockR2Bucket();
  const images = {
    input() {
      const chain = {
        transform() { return chain; },
        output() {
          return {
            response: () => new Response('small-webp', { headers: { 'Content-Type': 'image/webp' } }),
          };
        },
      };
      return chain;
    },
  };
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket, IMAGES: images };
  await bucket.put('large-photo.jpg', 'full-resolution-image', { httpMetadata: { contentType: 'image/jpeg' } });
  const response = await thumbnail({
    env,
    request: new Request('http://localhost/api/thumbnail?path=large-photo.jpg', {
      headers: { Cookie: await ownerCookie(env) },
    }),
  });
  assert.equal(response.headers.get('Content-Type'), 'image/webp');
  assert.equal(await response.text(), 'small-webp');
});

test('file can be moved to trash, restored, and permanently purged', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket };
  const cookie = await ownerCookie(env);
  await bucket.put('docs/report.txt', 'report');

  const trashed = await updateTrash({
    env,
    request: new Request('http://localhost/api/trash', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashId: 'trash-file-1234', path: 'docs/report.txt', isFolder: false }),
    }),
  });
  assert.equal((await trashed.json()).done, true);
  assert.equal(await bucket.head('docs/report.txt'), null);

  const listed = await listTrash({ env, request: new Request('http://localhost/api/trash', { headers: { Cookie: cookie } }) });
  assert.equal((await listed.json()).items.length, 1);

  const restored = await updateTrash({
    env,
    request: new Request('http://localhost/api/trash', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'restore', id: 'trash-file-1234', operationId: 'restore-file-1234' }),
    }),
  });
  assert.equal((await restored.json()).done, true);
  assert.equal(await (await bucket.get('docs/report.txt')).text(), 'report');

  await updateTrash({
    env,
    request: new Request('http://localhost/api/trash', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashId: 'trash-file-5678', path: 'docs/report.txt', isFolder: false }),
    }),
  });
  const purged = await purgeTrash({
    env,
    request: new Request('http://localhost/api/trash?id=trash-file-5678', { method: 'DELETE', headers: { Cookie: cookie } }),
  });
  assert.equal(purged.status, 200);
});

test('large folder trash and restore continue across batches', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner', SESSION_SECRET: 'secret', BUCKET: bucket };
  const cookie = await ownerCookie(env);
  for (let i = 0; i < 205; i += 1) await bucket.put('album/photo-' + i + '.jpg', String(i));

  let done = false;
  while (!done) {
    const response = await updateTrash({
      env,
      request: new Request('http://localhost/api/trash', {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashId: 'trash-folder-1234', path: 'album/', isFolder: true }),
      }),
    });
    done = (await response.json()).done;
  }
  assert.equal((await bucket.list({ prefix: 'album/' })).objects.length, 0);

  done = false;
  while (!done) {
    const response = await updateTrash({
      env,
      request: new Request('http://localhost/api/trash', {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'restore', id: 'trash-folder-1234', operationId: 'restore-folder-1234' }),
      }),
    });
    done = (await response.json()).done;
  }
  assert.equal((await bucket.list({ prefix: 'album/' })).objects.length, 205);
});
