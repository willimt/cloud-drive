// 列出目录（需要登录）
import { json, parsePath, listDir } from '../_shared/bucket.js';
import { getOwnerSession } from '../_shared/auth.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await getOwnerSession(request, env);
  if (!session) return json({ error: '未登录' }, 401);

  const path = parsePath(request);
  const data = await listDir(env.BUCKET, path);
  return json(data);
}
