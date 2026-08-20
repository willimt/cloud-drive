// 用户可控路径校验：阻止访问系统对象、保留标记和异常路径。
const RESERVED_SEGMENTS = new Set(['_$system$', '_$folder$']);
const encoder = new TextEncoder();

export function normalizeUserPath(input, options = {}) {
  const allowEmpty = !!options.allowEmpty;
  const directory = options.directory;
  let path = String(input == null ? '' : input).replace(/^\/+/, '');

  if (path.includes('\\')) return { ok: false, error: '路径不能包含反斜杠' };
  if (/[\u0000-\u001f\u007f]/.test(path)) return { ok: false, error: '路径包含非法控制字符' };

  path = path.replace(/\/+$/, '');
  if (!path) {
    return allowEmpty
      ? { ok: true, value: '' }
      : { ok: false, error: '路径不能为空' };
  }

  const segments = path.split('/');
  if (segments.some((s) => !s)) return { ok: false, error: '路径不能包含空目录名' };
  if (segments.some((s) => s === '.' || s === '..')) return { ok: false, error: '路径不能包含 . 或 ..' };
  if (segments.some((s) => RESERVED_SEGMENTS.has(s))) return { ok: false, error: '该名称为系统保留名称' };
  if (segments.some((s) => !s.trim())) return { ok: false, error: '文件或目录名称不能为空白字符' };

  const normalized = directory === true ? path + '/' : path;
  if (encoder.encode(normalized).length > 1024) return { ok: false, error: '路径过长' };
  if (directory === false && /\/$/.test(String(input))) return { ok: false, error: '文件路径不能以 / 结尾' };

  return { ok: true, value: normalized };
}

// 文件和文件夹不能使用相同显示路径；检查两种 R2 表示是否任一存在。
export async function visiblePathExists(bucket, path) {
  const clean = String(path || '').replace(/\/+$/, '');
  if (!clean) return true;
  if (await bucket.head(clean)) return true;
  const listed = await bucket.list({ prefix: clean + '/', limit: 1 });
  return !!((listed.objects && listed.objects.length) || (listed.delimitedPrefixes && listed.delimitedPrefixes.length));
}

export async function userPathExists(bucket, path, directory) {
  const clean = String(path || '').replace(/\/+$/, '');
  if (!clean) return false;
  if (!directory) return !!(await bucket.head(clean));
  const listed = await bucket.list({ prefix: clean + '/', limit: 1 });
  return !!((listed.objects && listed.objects.length) || (listed.delimitedPrefixes && listed.delimitedPrefixes.length));
}

// 上传同名文件时保留扩展名，并依次生成 name (1).ext、name (2).ext。
export function numberedUploadPath(requestedPath, number) {
  if (!number) return requestedPath;
  const slash = requestedPath.lastIndexOf('/');
  const directory = slash >= 0 ? requestedPath.slice(0, slash + 1) : '';
  const filename = slash >= 0 ? requestedPath.slice(slash + 1) : requestedPath;
  const dot = filename.lastIndexOf('.');
  const hasExtension = dot > 0 && dot < filename.length - 1;
  const stem = hasExtension ? filename.slice(0, dot) : filename;
  const extension = hasExtension ? filename.slice(dot) : '';

  return directory + stem + ' (' + number + ')' + extension;
}

export async function nextAvailableUploadPath(bucket, requestedPath) {
  for (let number = 0; number <= 10000; number += 1) {
    const candidate = numberedUploadPath(requestedPath, number);
    if (!(await visiblePathExists(bucket, candidate))) return candidate;
  }
  throw new Error('同名文件过多，无法生成可用文件名');
}
