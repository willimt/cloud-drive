import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../functions/_shared/auth.js';
import { putShare } from '../functions/_shared/share.js';
import { onRequestPut as write, onRequestPost as postWrite } from '../functions/api/write.js';
import { onRequestPost as verifyShare } from '../functions/api/share/[id]/verify.js';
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
