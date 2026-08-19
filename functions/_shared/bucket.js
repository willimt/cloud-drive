// 存储工具：路径解析、目录列表、递归删除/移动
export const SYSTEM = '_$system$/';

export function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {}),
  });
}

export function notFound() {
  return new Response('Not found', { status: 404 });
}

// 从查询参数里取 path，去掉前导斜杠
export function parsePath(request) {
  const url = new URL(request.url);
  const p = url.searchParams.get('path') || '';
  return p.replace(/^\/+/, '');
}

// 列出某目录下的文件和子目录（不含系统目录、不含文件夹标记）
export async function listDir(bucket, path) {
  const prefix = path ? (path.endsWith('/') ? path : path + '/') : '';
  const res = await bucket.list({
    prefix,
    delimiter: '/',
    include: ['httpMetadata', 'customMetadata'],
  });

  const files = (res.objects || [])
    .filter((o) => !o.key.endsWith('/_$folder$'))
    .map((o) => ({
      key: o.key,
      name: o.key.split('/').filter(Boolean).pop() || o.key,
      size: o.size,
      uploaded: o.uploaded,
      contentType: (o.httpMetadata && o.httpMetadata.contentType) || null,
    }));

  let folders = (res.delimitedPrefixes || []).filter((f) => f !== SYSTEM && f !== prefix);

  return { files, folders };
}

// 递归删除某个前缀下的所有对象（用于删除文件夹）
export async function deletePrefix(bucket, prefix) {
  const p = prefix.endsWith('/') ? prefix : prefix + '/';
  let cursor;
  do {
    const res = await bucket.list({ prefix: p, cursor });
    const keys = (res.objects || []).map((o) => o.key);
    for (const k of keys) await bucket.delete(k);
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
}

// 复制单个对象（保留元数据）
export async function copyObject(bucket, src, dst) {
  const obj = await bucket.get(src);
  if (!obj) throw new Error('源文件不存在: ' + src);
  await bucket.put(dst, obj.body, {
    httpMetadata: obj.httpMetadata,
    customMetadata: obj.customMetadata,
  });
}

// 移动整个前缀（文件夹）；from / to 均以 / 结尾
export async function movePrefix(bucket, from, to) {
  const fromP = from.endsWith('/') ? from : from + '/';
  const toP = to.endsWith('/') ? to : to + '/';
  let cursor;
  do {
    const res = await bucket.list({ prefix: fromP, cursor });
    for (const o of res.objects || []) {
      const rel = o.key.slice(fromP.length);
      await copyObject(bucket, o.key, toP + rel);
      await bucket.delete(o.key);
    }
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
}
