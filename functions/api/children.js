// 列出目录（需要登录）
import { json, parsePath, listDir } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';
import { normalizeUserPath } from '../_shared/validation.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const checked = normalizeUserPath(parsePath(request), { allowEmpty: true, directory: true });
  if (!checked.ok) return json({ error: checked.error }, 400);
  const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
  const data = await listDir(env.BUCKET, checked.value, { cursor, limit: 200 });
  return json(data);
}
