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

// 分页列出某目录下的文件和子目录（不含系统目录、不含文件夹标记）
export async function listDir(bucket, path, options = {}) {
  const prefix = path ? (path.endsWith('/') ? path : path + '/') : '';
  const listOptions = {
    prefix,
    delimiter: '/',
    include: ['httpMetadata', 'customMetadata'],
    limit: Math.min(1000, Math.max(1, Number(options.limit) || 500)),
  };
  if (options.cursor) listOptions.cursor = options.cursor;
  const res = await bucket.list(listOptions);

  const files = (res.objects || [])
    .filter((o) => !o.key.endsWith('/_$folder$'))
    .map((o) => ({
      key: o.key,
      name: o.key.split('/').filter(Boolean).pop() || o.key,
      size: o.size,
      uploaded: Number(o.customMetadata && o.customMetadata.fdUploadedAt) || o.uploaded,
      contentType: (o.httpMetadata && o.httpMetadata.contentType) || null,
    }));

  let folders = (res.delimitedPrefixes || []).filter((f) => f !== SYSTEM && f !== prefix);

  return {
    files,
    folders,
    cursor: res.truncated ? res.cursor : null,
    truncated: !!res.truncated,
  };
}

// 递归删除某个前缀下的所有对象（用于删除文件夹）
export async function deletePrefix(bucket, prefix) {
  const p = prefix.endsWith('/') ? prefix : prefix + '/';
  while (true) {
    const res = await bucket.list({ prefix: p, limit: 1000 });
    const keys = (res.objects || []).map((o) => o.key);
    if (!keys.length) return;
    await bucket.delete(keys);
  }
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

// 条件写入是防止“先检查、后写入”竞态的最后一道保护。
export async function putObjectIfAbsent(bucket, key, body, options = {}) {
  return bucket.put(key, body, Object.assign({}, options, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
  }));
}

export async function copyObjectIfAbsent(bucket, src, dst, customMetadata = {}) {
  const obj = await bucket.get(src);
  if (!obj) throw new Error('源文件不存在: ' + src);
  const stored = await putObjectIfAbsent(bucket, dst, obj.body, {
    httpMetadata: obj.httpMetadata,
    customMetadata: Object.assign({}, obj.customMetadata || {}, customMetadata),
  });
  if (!stored && obj.body && typeof obj.body.cancel === 'function') {
    try { await obj.body.cancel(); } catch (error) {}
  }
  return stored;
}
