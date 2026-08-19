// 分享记录：存储在 R2 的 _$system$/shares/{id}.json，无需额外绑定 KV/D1
import { SYSTEM } from './bucket.js';
import { randomHex, bytesToHex, hexToBytes, timingSafeEqual } from './auth.js';

const enc = new TextEncoder();

export function shareKey(id) {
  return SYSTEM + 'shares/' + id + '.json';
}

export async function getShare(bucket, id) {
  try {
    const obj = await bucket.get(shareKey(id));
    if (!obj) return null;
    return JSON.parse(await obj.text());
  } catch (e) {
    return null;
  }
}

export async function putShare(bucket, share) {
  await bucket.put(shareKey(share.id), JSON.stringify(share), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function deleteShare(bucket, id) {
  await bucket.delete(shareKey(id));
}

export async function listShares(bucket) {
  const out = [];
  let cursor;
  do {
    const res = await bucket.list({ prefix: SYSTEM + 'shares/', cursor });
    for (const o of res.objects || []) {
      try {
        const obj = await bucket.get(o.key);
        out.push(JSON.parse(await obj.text()));
      } catch (e) {}
    }
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
  return out;
}

export function isShareExpired(share) {
  return !!(share.expiresAt && Date.now() > share.expiresAt);
}

// 剥离敏感字段后返回给前端
export function publicShare(s) {
  return {
    id: s.id,
    name: s.name,
    isFolder: !!s.isFolder,
    path: s.path,
    needsPassword: !!s.passwordHash,
    expiresAt: s.expiresAt || null,
    createdAt: s.createdAt || null,
  };
}

// PBKDF2 口令哈希
export async function hashPassword(password, saltHex) {
  const salt = hexToBytes(saltHex);
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

export async function verifySharePassword(password, share) {
  if (!share.passwordHash) return true;
  const h = await hashPassword(password, share.salt);
  return timingSafeEqual(h, share.passwordHash);
}
