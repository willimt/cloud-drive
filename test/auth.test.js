import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken, verifyToken } from '../functions/_shared/auth.js';
import { onRequestPost as login } from '../functions/api/auth.js';
import { MockR2Bucket } from '../test-support/mock-r2.js';

test('signs and verifies owner tokens and rejects a different secret', async () => {
  const token = await signToken({ type: 'owner' }, { AUTH_PASSWORD: 'correct' }, 60_000);
  assert.equal((await verifyToken(token, { AUTH_PASSWORD: 'correct' })).type, 'owner');
  assert.equal(await verifyToken(token, { AUTH_PASSWORD: 'wrong' }), null);
});

test('uses SESSION_SECRET independently from the login password', async () => {
  const env = { AUTH_PASSWORD: 'same-password', SESSION_SECRET: 'session-secret-a' };
  const token = await signToken({ type: 'owner' }, env, 60_000);
  assert.equal((await verifyToken(token, env)).type, 'owner');
  assert.equal(await verifyToken(token, { AUTH_PASSWORD: 'same-password', SESSION_SECRET: 'session-secret-b' }), null);
});

test('token signing fails closed when no server secret is configured', async () => {
  await assert.rejects(() => signToken({ type: 'owner' }, {}, 60_000), /SESSION_SECRET|AUTH_PASSWORD/);
  assert.equal(await verifyToken('invalid.token', {}), null);
});

test('blocks an address after five failed login attempts', async () => {
  const env = { AUTH_PASSWORD: 'correct', BUCKET: new MockR2Bucket() };
  let response;
  for (let i = 0; i < 5; i += 1) {
    response = await login({
      env,
      request: new Request('http://localhost/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({ password: 'wrong' }),
      }),
    });
  }
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get('Retry-After')) > 0);

  const blockedCorrectPassword = await login({
    env,
    request: new Request('http://localhost/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
      body: JSON.stringify({ password: 'correct' }),
    }),
  });
  assert.equal(blockedCorrectPassword.status, 429);
});

test('concurrent failed logins do not lose rate-limit increments', async () => {
  const env = { AUTH_PASSWORD: 'correct', BUCKET: new MockR2Bucket() };
  const attempts = Array.from({ length: 5 }, () => login({
    env,
    request: new Request('http://localhost/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' },
      body: JSON.stringify({ password: 'wrong' }),
    }),
  }));
  const responses = await Promise.all(attempts);
  assert.ok(responses.some((response) => response.status === 429));

  const blocked = await login({
    env,
    request: new Request('http://localhost/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' },
      body: JSON.stringify({ password: 'correct' }),
    }),
  });
  assert.equal(blocked.status, 429);
});

test('successful login returns an HttpOnly owner cookie', async () => {
  const response = await login({
    env: { AUTH_PASSWORD: 'correct', BUCKET: new MockR2Bucket() },
    request: new Request('https://drive.example/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
      body: JSON.stringify({ password: 'correct' }),
    }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie'), /^fd_session=.*HttpOnly.*Secure/);
});
