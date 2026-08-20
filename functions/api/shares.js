// 管理分享（需登录）：列出 / 创建 / 撤销
import { json } from '../_shared/bucket.js';
import { getOwnerSession, randomHex } from '../_shared/auth.js';
import { putShare, deleteShare, listShares, publicShare, hashPassword } from '../_shared/share.js';
import { normalizeUserPath, userPathExists } from '../_shared/validation.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const shares = await listShares(env.BUCKET);
  const origin = new URL(request.url).origin;
  return json(
    shares
      .map(publicShare)
      .map((s) => Object.assign(s, { url: origin + '/s/' + s.id }))
  );
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  let body = {};
  try {
    body = await request.json();
  } catch (e) {}

  const rawPath = String(body.path || '').replace(/^\/+/, '');
  const isFolder = !!body.isFolder || rawPath.endsWith('/');
  const checked = normalizeUserPath(rawPath, { directory: isFolder });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const path = checked.value;
  if (!(await userPathExists(env.BUCKET, path, isFolder))) {
    return json({ error: '分享目标不存在' }, 404);
  }
  const id = randomHex(12);

  const share = {
    id,
    path,
    isFolder,
    name: path.split('/').filter(Boolean).pop() || path,
    passwordHash: null,
    salt: null,
    expiresAt: body.expiresAt ? Number(body.expiresAt) : null,
    createdAt: Date.now(),
  };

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

  const id = new URL(request.url).searchParams.get('id');
  if (!id) return json({ error: '缺少 id' }, 400);
  await deleteShare(env.BUCKET, id);
  return json({ ok: true });
}
