// 分享记录：存储在 R2 的 _$system$/shares/{id}.json，无需额外绑定 KV/D1
import { SYSTEM } from './bucket.js';
import { randomHex, bytesToHex, hexToBytes, timingSafeEqual } from './auth.js';
import { mapWithConcurrency } from './concurrency.js';

const enc = new TextEncoder();
const SUMMARY_METADATA = 'fdShareSummary';
const REVOKED_METADATA = 'fdShareRevoked';

export function shareKey(id) {
  return SYSTEM + 'shares/' + id + '.json';
}

export async function getShare(bucket, id) {
  try {
    const obj = await bucket.get(shareKey(id));
    if (!obj) return null;
    const share = JSON.parse(await obj.text());
    return share.revokedAt ? null : share;
  } catch (e) {
    return null;
  }
}

export async function putShare(bucket, share) {
  await bucket.put(shareKey(share.id), JSON.stringify(share), {
    httpMetadata: { contentType: 'application/json' },
    // R2 list can return custom metadata without an extra get per share. Keep
    // only the owner-safe fields here; password hashes remain in the body.
    customMetadata: {
      [SUMMARY_METADATA]: JSON.stringify(publicShare(share)),
      [REVOKED_METADATA]: share.revokedAt ? '1' : '0',
    },
  });
}

export async function deleteShare(bucket, id) {
  await bucket.delete(shareKey(id));
}

export async function deleteAllShares(bucket) {
  let deleted = 0;
  while (true) {
    const listed = await bucket.list({ prefix: SYSTEM + 'shares/', limit: 1000 });
    const keys = (listed.objects || []).map((object) => object.key);
    if (!keys.length) return deleted;
    await bucket.delete(keys);
    deleted += keys.length;
  }
}

export async function listSharesPage(bucket, cursor, limit = 100) {
  const pageLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const res = await bucket.list({
    prefix: SYSTEM + 'shares/',
    cursor: cursor || undefined,
    limit: pageLimit,
    include: ['customMetadata'],
  });
  const legacyItems = [];
  const loaded = await mapWithConcurrency(res.objects || [], 6, async (object) => {
      const metadata = object.customMetadata || {};
      if (metadata[SUMMARY_METADATA]) {
        if (metadata[REVOKED_METADATA] === '1') return null;
        try { return JSON.parse(metadata[SUMMARY_METADATA]); } catch (error) {}
      }
      try {
        const value = await bucket.get(object.key);
        if (!value) return null;
        const share = JSON.parse(await value.text());
        if (share) legacyItems.push(share);
        return share;
      } catch (e) {
        return null;
      }
  });
  return {
    items: loaded.filter((share) => share && !share.revokedAt),
    cursor: res.truncated ? res.cursor : null,
    legacyItems,
  };
}

export async function maintainSharesForPathPage(bucket, options) {
  const from = String(options.from || '');
  const to = String(options.to || '');
  const isFolder = !!options.isFolder;
  const mode = options.mode === 'rewrite' ? 'rewrite' : 'revoke';
  const res = await bucket.list({
    prefix: SYSTEM + 'shares/',
    cursor: options.cursor || undefined,
    limit: 100,
  });
  let changed = 0;
  await mapWithConcurrency(res.objects || [], 6, async (object) => {
    const value = await bucket.get(object.key);
    if (!value) return;
    let share;
    try { share = JSON.parse(await value.text()); } catch (error) { return; }
    if (!share || share.revokedAt) return;
    const affected = share.path === from || (isFolder && share.path.startsWith(from));
    if (!affected) return;
    if (mode === 'rewrite') {
      share.path = to + share.path.slice(from.length);
      share.name = share.path.replace(/\/+$/, '').split('/').pop() || share.name;
    } else {
      share.revokedAt = Date.now();
    }
    await putShare(bucket, share);
    changed += 1;
  });
  return {
    changed,
    cursor: res.truncated ? res.cursor : null,
  };
}

export async function listShares(bucket) {
  const out = [];
  let cursor = null;
  do {
    const page = await listSharesPage(bucket, cursor, 100);
    out.push(...page.items);
    cursor = page.cursor;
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
    needsPassword: Object.prototype.hasOwnProperty.call(s, 'needsPassword')
      ? !!s.needsPassword
      : !!s.passwordHash,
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
