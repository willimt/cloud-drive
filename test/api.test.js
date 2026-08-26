import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../functions/_shared/auth.js';
import { putShare, listShares } from '../functions/_shared/share.js';
import { onRequestPut as write, onRequestPost as postWrite } from '../functions/api/write.js';
import {
  onRequestGet as getShares,
  onRequestPost as updateShares,
  onRequestDelete as deleteShares,
} from '../functions/api/shares.js';
import { onRequestPost as verifyShare } from '../functions/api/share/[id]/verify.js';
import { onRequestGet as getShareInfo } from '../functions/api/share/[id]/index.js';
import { onRequestGet as sharedRaw } from '../functions/api/share/[id]/raw.js';
import { onRequestGet as raw } from '../functions/api/raw.js';
import { MockR2Bucket } from '../test-support/mock-r2.js';

test('upload keeps the original and adds a numeric suffix to a duplicate', async () => {
  const bucket = new MockR2Bucket();
  await bucket.put('hello.txt', 'original');
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const response = await write({
    env,
    request: new Request('http://localhost/api/write?path=hello.txt', {
      method: 'PUT',
      headers: { Cookie: 'fd_session=' + token, 'Content-Type': 'text/plain' },
      body: 'replacement',
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.key, 'hello (1).txt');
  assert.equal(result.renamedFrom, 'hello.txt');
  assert.equal(await (await bucket.get('hello.txt')).text(), 'original');
  assert.equal(await (await bucket.get('hello (1).txt')).text(), 'replacement');
});

test('concurrent same-name uploads reserve different destination keys', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const upload = (contents) => write({
    env,
    request: new Request('http://localhost/api/write?path=photo.jpg', {
      method: 'PUT',
      headers: { Cookie: 'fd_session=' + token, 'Content-Type': 'image/jpeg' },
      body: contents,
    }),
  });
  const responses = await Promise.all([upload('first'), upload('second')]);
  const keys = (await Promise.all(responses.map((response) => response.json()))).map((item) => item.key).sort();
  assert.deepEqual(keys, ['photo (1).jpg', 'photo.jpg']);
  assert.ok(await bucket.head('photo.jpg'));
  assert.ok(await bucket.head('photo (1).jpg'));
});

test('markdown files are created with their content type and upload time', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const create = (body) => write({
    env,
    request: new Request('http://localhost/api/write?path=notes%2Fdaily.md', {
      method: 'PUT',
      headers: { Cookie: 'fd_session=' + token, 'Content-Type': 'text/markdown;charset=utf-8' },
      body,
    }),
  });

  const first = await create('# Daily note');
  const second = await create('Second note');
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).key, 'notes/daily (1).md');

  const stored = await bucket.get('notes/daily.md');
  assert.equal(await stored.text(), '# Daily note');
  assert.equal(stored.httpMetadata.contentType, 'text/markdown;charset=utf-8');
  assert.ok(Number(stored.customMetadata.fdUploadedAt) > 0);
});

test('multipart upload initialization returns its numbered destination path', async () => {
  const bucket = new MockR2Bucket();
  await bucket.put('video.mp4', 'original');
  await bucket.put('video (1).mp4', 'another');
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const response = await postWrite({
    env,
    request: new Request('http://localhost/api/write?path=video.mp4&uploads', {
      method: 'POST',
      headers: { Cookie: 'fd_session=' + token, 'x-content-type': 'video/mp4' },
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.key, 'video (2).mp4');
  assert.equal(result.renamedFrom, 'video.mp4');
});

test('passwordless share can exchange an empty password for a download session', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  await bucket.put('public/readme.txt', 'shared contents', { httpMetadata: { contentType: 'text/plain' } });
  await putShare(bucket, {
    id: 'abc123',
    path: 'public/readme.txt',
    name: 'readme.txt',
    isFolder: false,
    passwordHash: null,
    salt: null,
    expiresAt: null,
    createdAt: Date.now(),
  });

  const verified = await verifyShare({
    env,
    params: { id: 'abc123' },
    request: new Request('https://drive.example/api/share/abc123/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: '' }),
    }),
  });
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get('Set-Cookie').split(';')[0];

  const downloaded = await raw({
    env,
    request: new Request('https://drive.example/api/raw?path=public%2Freadme.txt', {
      headers: { Cookie: cookie },
    }),
  });
  assert.equal(downloaded.status, 200);
  assert.equal(await downloaded.text(), 'shared contents');
});

test('a browser can keep independent sessions for multiple shares', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const ids = ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'];
  for (const [index, id] of ids.entries()) {
    const path = 'public/file-' + index + '.txt';
    await bucket.put(path, 'contents-' + index);
    await putShare(bucket, {
      id, path, name: 'file-' + index + '.txt', isFolder: false,
      passwordHash: null, salt: null, expiresAt: null, createdAt: Date.now(),
    });
  }
  const cookies = [];
  for (const id of ids) {
    const response = await verifyShare({
      env,
      params: { id },
      request: new Request('https://drive.example/api/share/' + id + '/verify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }),
    });
    cookies.push(response.headers.get('Set-Cookie').split(';')[0]);
  }
  for (let index = 0; index < ids.length; index += 1) {
    const response = await raw({
      env,
      request: new Request('https://drive.example/api/raw?path=public%2Ffile-' + index + '.txt', {
        headers: { Cookie: cookies.join('; ') },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'contents-' + index);
  }
});

test('public share APIs do not expose the internal R2 object path', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const id = 'cccccccccccccccccccccccc';
  await bucket.put('private/folders/secret.txt', 'hidden-path-content');
  await putShare(bucket, {
    id, path: 'private/folders/secret.txt', name: 'secret.txt', isFolder: false,
    passwordHash: null, salt: null, expiresAt: null, createdAt: Date.now(),
  });
  const verified = await verifyShare({
    env, params: { id },
    request: new Request('https://drive.example/api/share/' + id + '/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }),
  });
  const cookie = verified.headers.get('Set-Cookie').split(';')[0];
  const infoResponse = await getShareInfo({
    env, params: { id }, request: new Request('https://drive.example/api/share/' + id, { headers: { Cookie: cookie } }),
  });
  const info = await infoResponse.json();
  assert.equal(Object.hasOwn(info, 'root'), false);
  assert.equal(JSON.stringify(info).includes('private/folders'), false);

  const fileResponse = await sharedRaw({
    env, params: { id },
    request: new Request('https://drive.example/api/share/' + id + '/raw', { headers: { Cookie: cookie } }),
  });
  assert.equal(await fileResponse.text(), 'hidden-path-content');
});

test('owner can revoke every share in one request', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  for (let i = 0; i < 1005; i += 1) {
    await putShare(bucket, {
      id: 'share-' + i,
      path: 'file-' + i + '.txt',
      name: 'file-' + i + '.txt',
      isFolder: false,
      passwordHash: null,
      salt: null,
      expiresAt: null,
      createdAt: Date.now(),
    });
  }
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const response = await deleteShares({
    env,
    request: new Request('http://localhost/api/shares?all=1', {
      method: 'DELETE',
      headers: { Cookie: 'fd_session=' + token },
    }),
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.deleted, 1005);
  assert.deepEqual(bucket.deleteCalls.slice(-2).map((keys) => keys.length), [1000, 5]);
  assert.deepEqual(await listShares(bucket), []);
});

test('share management is paginated and rewrites moved paths', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  for (let i = 0; i < 205; i += 1) {
    await putShare(bucket, {
      id: 'page-' + String(i).padStart(4, '0'),
      path: 'old/file-' + i + '.txt',
      name: 'file-' + i + '.txt',
      isFolder: false,
      passwordHash: null,
      salt: null,
      expiresAt: null,
      createdAt: Date.now(),
    });
  }
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const cookie = { Cookie: 'fd_session=' + token };
  const first = await getShares({ env, request: new Request('http://localhost/api/shares', { headers: cookie }) });
  const firstPage = await first.json();
  assert.equal(firstPage.items.length, 100);
  assert.ok(firstPage.cursor);

  let cursor = null;
  let changed = 0;
  do {
    const response = await updateShares({
      env,
      request: new Request('http://localhost/api/shares', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, cookie),
        body: JSON.stringify({
          op: 'maintain-path', from: 'old/', to: 'new/', isFolder: true, mode: 'rewrite', cursor,
        }),
      }),
    });
    const page = await response.json();
    changed += page.changed;
    cursor = page.cursor;
  } while (cursor);
  assert.equal(changed, 205);
  assert.ok((await listShares(bucket)).every((share) => share.path.startsWith('new/')));
});

test('share management lists metadata-backed records without fetching every body', async () => {
  class CountingBucket extends MockR2Bucket {
    constructor() {
      super();
      this.shareGets = 0;
    }

    async get(key, options) {
      if (key.startsWith('_$system$/shares/')) this.shareGets += 1;
      return super.get(key, options);
    }
  }

  const bucket = new CountingBucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  for (let index = 0; index < 10; index += 1) {
    await putShare(bucket, {
      id: 'fast-' + index,
      path: 'files/file-' + index + '.txt',
      name: 'file-' + index + '.txt',
      isFolder: false,
      passwordHash: index === 0 ? 'test-hash' : null,
      salt: null,
      expiresAt: null,
      createdAt: Date.now(),
    });
  }
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const response = await getShares({
    env,
    request: new Request('http://localhost/api/shares?limit=30', {
      headers: { Cookie: 'fd_session=' + token },
    }),
  });
  const result = await response.json();
  assert.equal(result.items.length, 10);
  assert.equal(result.items.find((item) => item.id === 'fast-0').needsPassword, true);
  assert.equal(bucket.shareGets, 0);
});

test('listing upgrades legacy share records for faster subsequent requests', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  const legacy = {
    id: 'legacy-share',
    path: 'legacy.txt',
    name: 'legacy.txt',
    isFolder: false,
    passwordHash: null,
    salt: null,
    expiresAt: null,
    createdAt: Date.now(),
  };
  await bucket.put('_$system$/shares/legacy-share.json', JSON.stringify(legacy));
  const token = await signToken({ type: 'owner' }, env, 60_000);
  let background;
  const response = await getShares({
    env,
    request: new Request('http://localhost/api/shares', {
      headers: { Cookie: 'fd_session=' + token },
    }),
    waitUntil(promise) { background = promise; },
  });
  assert.equal((await response.json()).items.length, 1);
  assert.ok(background);
  await background;
  const upgraded = await bucket.head('_$system$/shares/legacy-share.json');
  assert.ok(upgraded.customMetadata.fdShareSummary);
});

test('file rename preserves metadata and never overwrites an existing target', async () => {
  const bucket = new MockR2Bucket();
  const env = { AUTH_PASSWORD: 'owner-secret', BUCKET: bucket };
  await bucket.put('old-name.bin', 'contents', {
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: { fdUploadedAt: '12345' },
  });
  const token = await signToken({ type: 'owner' }, env, 60_000);
  const move = (from, to, moveId) => postWrite({
    env,
    request: new Request('http://localhost/api/write?op=move', {
      method: 'POST',
      headers: { Cookie: 'fd_session=' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, moveId }),
    }),
  });

  const renamed = await move('old-name.bin', 'new-name.bin', 'rename-fast-1234');
  assert.equal(renamed.status, 200);
  assert.equal(await bucket.head('old-name.bin'), null);
  const target = await bucket.get('new-name.bin');
  assert.equal(await target.text(), 'contents');
  assert.equal(target.customMetadata.fdUploadedAt, '12345');

  await bucket.put('another.bin', 'source');
  const conflict = await move('another.bin', 'new-name.bin', 'rename-fast-5678');
  assert.equal(conflict.status, 409);
  assert.equal(await (await bucket.get('another.bin')).text(), 'source');
  assert.equal(await (await bucket.get('new-name.bin')).text(), 'contents');
});
