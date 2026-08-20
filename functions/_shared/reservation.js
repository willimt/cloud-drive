import { SYSTEM } from './bucket.js';

const encoder = new TextEncoder();
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function normalizedPath(path) {
  return String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
}

async function digestHex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function keyFor(path) {
  return SYSTEM + 'reservations/' + await digestHex(normalizedPath(path)) + '.json';
}

async function readReservation(bucket, path) {
  const key = await keyFor(path);
  const object = await bucket.get(key);
  if (!object) return { key, object: null, record: null };
  try {
    return { key, object, record: JSON.parse(await object.text()) };
  } catch (error) {
    return { key, object, record: null };
  }
}

function ancestorPaths(path) {
  const clean = normalizedPath(path).replace(/\/+$/, '');
  const segments = clean.split('/').filter(Boolean);
  const ancestors = [];
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push(segments.slice(0, index).join('/') + '/');
  }
  return ancestors;
}

async function occupiedByOther(bucket, path, ownerId, now) {
  const current = await readReservation(bucket, path);
  return !!(
    current.record &&
    current.record.ownerId !== ownerId &&
    Number(current.record.expiresAt || 0) > now
  );
}

export async function hasBlockingAncestor(bucket, path, ownerId) {
  const now = Date.now();
  for (const ancestor of ancestorPaths(path)) {
    if (await occupiedByOther(bucket, ancestor, ownerId, now)) return true;
  }
  return false;
}

export async function reservePath(bucket, path, ownerId, ttlMs = DEFAULT_TTL_MS) {
  const normalized = normalizedPath(path);
  const now = Date.now();
  for (const ancestor of ancestorPaths(normalized)) {
    if (await occupiedByOther(bucket, ancestor, ownerId, now)) return false;
  }

  const current = await readReservation(bucket, normalized);
  if (current.record && current.record.ownerId === ownerId && Number(current.record.expiresAt || 0) > now) {
    return true;
  }
  if (current.record && current.record.ownerId !== ownerId && Number(current.record.expiresAt || 0) > now) {
    return false;
  }

  const record = JSON.stringify({ path: normalized, ownerId, expiresAt: now + ttlMs });
  const onlyIf = current.object
    ? { etagMatches: current.object.etag || current.object.httpEtag }
    : new Headers({ 'If-None-Match': '*' });
  const stored = await bucket.put(current.key, record, {
    onlyIf,
    httpMetadata: { contentType: 'application/json' },
  });
  return !!stored;
}

export async function reservePaths(bucket, paths, ownerId, ttlMs = DEFAULT_TTL_MS) {
  const unique = Array.from(new Set((paths || []).map(normalizedPath))).sort();
  const acquired = [];
  for (const path of unique) {
    if (!(await reservePath(bucket, path, ownerId, ttlMs))) {
      await releasePaths(bucket, acquired, ownerId);
      return false;
    }
    acquired.push(path);
  }
  return true;
}

export async function validateReservation(bucket, path, ownerId) {
  const current = await readReservation(bucket, path);
  return !!(
    current.record &&
    current.record.ownerId === ownerId &&
    Number(current.record.expiresAt || 0) > Date.now()
  );
}

export async function releasePath(bucket, path, ownerId) {
  try {
    const current = await readReservation(bucket, path);
    if (!current.record || current.record.ownerId !== ownerId || Number(current.record.expiresAt || 0) <= Date.now()) return false;
    await bucket.delete(current.key);
    return true;
  } catch (error) {
    console.warn('Failed to release path reservation', { path, message: error && error.message });
    return false;
  }
}

export async function releasePaths(bucket, paths, ownerId) {
  for (const path of paths || []) await releasePath(bucket, path, ownerId);
}

export const reservationTtlMs = DEFAULT_TTL_MS;
