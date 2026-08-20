const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function toBytes(body) {
  if (body == null) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body.slice();
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (typeof body === 'string') return encoder.encode(body);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

export class MockR2Bucket {
  constructor() {
    this.data = new Map();
    this.deleteCalls = [];
  }

  async put(key, body, options = {}) {
    const bytes = await toBytes(body);
    const record = {
      key,
      bytes,
      httpMetadata: options.httpMetadata || {},
      customMetadata: options.customMetadata || {},
      uploaded: new Date(),
      httpEtag: '"mock-' + key.replace(/[^a-zA-Z0-9]/g, '-') + '-' + bytes.length + '"',
    };
    this.data.set(key, record);
    return this.object(record);
  }

  object(record, range) {
    if (!record) return null;
    const start = range ? range.offset : 0;
    const end = range ? start + range.length : record.bytes.length;
    const bytes = record.bytes.slice(start, end);
    return {
      key: record.key,
      size: record.bytes.length,
      uploaded: record.uploaded,
      httpMetadata: record.httpMetadata,
      customMetadata: record.customMetadata,
      httpEtag: record.httpEtag,
      body: bytes,
      text: async () => decoder.decode(bytes),
    };
  }

  async get(key, options = {}) {
    return this.object(this.data.get(key), options.range);
  }

  async head(key) {
    return this.object(this.data.get(key));
  }

  async delete(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    this.deleteCalls.push(list.slice());
    for (const key of list) this.data.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const delimiter = options.delimiter;
    const limit = options.limit || 1000;
    const entries = [];
    const seenPrefixes = new Set();

    for (const key of Array.from(this.data.keys()).sort()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (delimiter && rest.includes(delimiter)) {
        const grouped = prefix + rest.slice(0, rest.indexOf(delimiter) + 1);
        if (!seenPrefixes.has(grouped)) {
          seenPrefixes.add(grouped);
          entries.push({ type: 'prefix', value: grouped });
        }
      } else {
        entries.push({ type: 'object', value: this.object(this.data.get(key)) });
      }
    }

    const offset = Number(options.cursor) || 0;
    const page = entries.slice(offset, offset + limit);
    const nextOffset = offset + page.length;

    return {
      objects: page.filter((entry) => entry.type === 'object').map((entry) => entry.value),
      delimitedPrefixes: page.filter((entry) => entry.type === 'prefix').map((entry) => entry.value),
      truncated: nextOffset < entries.length,
      cursor: nextOffset < entries.length ? String(nextOffset) : undefined,
    };
  }

  async createMultipartUpload(key) {
    return { key, uploadId: 'mock-upload-' + key };
  }
}
