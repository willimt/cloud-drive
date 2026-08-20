// 管理分享（需登录）：列出 / 创建 / 撤销
import { json } from '../_shared/bucket.js';
import { getOwnerSession, randomHex } from '../_shared/auth.js';
import {
  putShare,
  deleteShare,
  deleteAllShares,
  listSharesPage,
  publicShare,
  hashPassword,
  maintainSharesForPathPage,
} from '../_shared/share.js';
import { normalizeUserPath, userPathExists } from '../_shared/validation.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  const page = await listSharesPage(
    env.BUCKET,
    url.searchParams.get('cursor') || null,
    url.searchParams.get('limit') || 100
  );
  // Upgrade old share records after responding. Subsequent list requests can
  // then use R2 list metadata instead of fetching every JSON object body.
  if (page.legacyItems.length && typeof context.waitUntil === 'function') {
    context.waitUntil(Promise.allSettled(page.legacyItems.map((share) => putShare(env.BUCKET, share))));
  }
  const origin = new URL(request.url).origin;
  return json({
    items: page.items
      .map(publicShare)
      .map((s) => Object.assign(s, { url: origin + '/s/' + s.id })),
    cursor: page.cursor,
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  if (body.op === 'maintain-path') {
    const isFolder = !!body.isFolder || String(body.from || '').endsWith('/');
    const fromChecked = normalizeUserPath(body.from, { directory: isFolder });
    if (!fromChecked.ok) return json({ error: fromChecked.error }, 400);
    const mode = body.mode === 'rewrite' ? 'rewrite' : 'revoke';
    let to = '';
    if (mode === 'rewrite') {
      const toChecked = normalizeUserPath(body.to, { directory: isFolder });
      if (!toChecked.ok) return json({ error: toChecked.error }, 400);
      to = toChecked.value;
    }
    return json(await maintainSharesForPathPage(env.BUCKET, {
      from: fromChecked.value,
      to,
      isFolder,
      mode,
      cursor: body.cursor || null,
    }));
  }

  const rawPath = String(body.path || '').replace(/^\/+/, '');
  const isFolder = !!body.isFolder || rawPath.endsWith('/');
  const checked = normalizeUserPath(rawPath, { directory: isFolder });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const path = checked.value;
  if (!(await userPathExists(env.BUCKET, path, isFolder))) {
    return json({ error: '分享目标不存在' }, 404);
  }
  const id = randomHex(12);
  let expiresAt = null;
  if (body.expiresAt != null && body.expiresAt !== '') {
    expiresAt = Number(body.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return json({ error: '分享到期时间必须是未来的有效时间' }, 400);
    }
  }

  const share = {
    id,
    path,
    isFolder,
    name: path.split('/').filter(Boolean).pop() || path,
    passwordHash: null,
    salt: null,
    expiresAt,
    createdAt: Date.now(),
  };

  if (body.password && String(body.password).length > 128) return json({ error: '分享密码不能超过 128 个字符' }, 400);
  if (body.password) {
    const salt = randomHex(16);
    share.salt = salt;
    share.passwordHash = await hashPassword(String(body.password), salt);
  }

  await putShare(env.BUCKET, share);
  const origin = new URL(request.url).origin;
  return json(Object.assign(publicShare(share), { url: origin + '/s/' + id }));
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const url = new URL(request.url);
  if (url.searchParams.get('all') === '1') {
    const deleted = await deleteAllShares(env.BUCKET);
    return json({ ok: true, deleted });
  }

  const id = url.searchParams.get('id');
  if (!id) return json({ error: '缺少 id' }, 400);
  await deleteShare(env.BUCKET, id);
  return json({ ok: true });
}
