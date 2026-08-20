function parseRangeHeader(header, total) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start;
  let end;
  if (match[1] === '') {
    const suffix = parseInt(match[2], 10);
    if (!suffix) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] === '' ? total - 1 : Math.min(parseInt(match[2], 10), total - 1);
    if (start > end || start >= total) return null;
  }
  return { start, end };
}

export async function serveObject(request, bucket, path, options = {}) {
  const head = await bucket.head(path);
  if (!head) return new Response('文件不存在', { status: 404 });

  const headers = new Headers();
  headers.set('Content-Type', (head.httpMetadata && head.httpMetadata.contentType) || 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Vary', 'Cookie');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', options.thumbnail ? 'private, max-age=300, must-revalidate' : 'private, no-cache');
  const etag = head.httpEtag || head.etag;
  if (etag) headers.set('ETag', etag);
  if (head.uploaded) headers.set('Last-Modified', new Date(head.uploaded).toUTCString());
  const filename = path.split('/').filter(Boolean).pop() || 'file';
  headers.set('Content-Disposition', options.download
    ? "attachment; filename*=UTF-8''" + encodeURIComponent(filename)
    : 'inline');

  const contentType = headers.get('Content-Type');
  if (!options.download && (contentType === 'text/html' || contentType === 'image/svg+xml')) {
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  }
  if (!request.headers.get('range') && etag && request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRangeHeader(request.headers.get('range'), head.size);
  let status = 200;
  let object;
  if (range) {
    object = await bucket.get(path, { range: { offset: range.start, length: range.end - range.start + 1 } });
    status = 206;
    headers.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + head.size);
    headers.set('Content-Length', String(range.end - range.start + 1));
  } else {
    object = await bucket.get(path);
    headers.set('Content-Length', String(head.size));
  }
  if (!object) return new Response('文件不存在', { status: 404 });
  return new Response(object.body, { status, headers });
}
