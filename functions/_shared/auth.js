// 认证与会话工具：HMAC 签名令牌（无状态，不依赖 KV/D1）、Cookie、口令校验
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- base64url ----------
export function b64url(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64url(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// ---------- hex ----------
export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytes;
}

export function randomHex(nBytes) {
  const b = new Uint8Array(nBytes);
  crypto.getRandomValues(b);
  return bytesToHex(b);
}

// ---------- HMAC ----------
async function hmac(keyStr, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(keyStr),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return new Uint8Array(sig);
}

// 常量时间比较，避免时序侧信道
export function timingSafeEqual(a, b) {
  const ba = enc.encode(String(a));
  const bb = enc.encode(String(b));
  const length = Math.max(ba.length, bb.length);
  let d = ba.length ^ bb.length;
  for (let i = 0; i < length; i++) d |= (ba[i] || 0) ^ (bb[i] || 0);
  return d === 0;
}

function secret(env) {
  const value = env && (env.SESSION_SECRET || env.AUTH_PASSWORD);
  return value ? String(value) : null;
}

// ---------- 令牌 ----------
export async function signToken(payload, env, ttlMs) {
  const signingSecret = secret(env);
  if (!signingSecret) throw new Error('服务端未配置 SESSION_SECRET 或 AUTH_PASSWORD');
  const exp = Date.now() + ttlMs;
  const data = Object.assign({}, payload, { exp });
  const body = b64url(enc.encode(JSON.stringify(data)));
  const sig = b64url(await hmac(signingSecret, body));
  return body + '.' + sig;
}

export async function verifyToken(token, env) {
  if (!token) return null;
  const signingSecret = secret(env);
  if (!signingSecret) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const body = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expect = b64url(await hmac(signingSecret, body));
  if (!timingSafeEqual(sig, expect)) return null;
  try {
    const data = JSON.parse(dec.decode(unb64url(body)));
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return data;
  } catch (e) {
    return null;
  }
}

// ---------- Cookie ----------
export function parseCookies(request) {
  const header = request.headers.get('Cookie') || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function sessionCookie(token, maxAgeSec, secure, name) {
  name = name || 'fd_session';
  let c = name + '=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + maxAgeSec;
  if (secure) c += '; Secure';
  return c;
}

export function clearCookie(name, secure) {
  let c = name + '=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';
  if (secure) c += '; Secure';
  return c;
}

export function isHttps(request) {
  return new URL(request.url).protocol === 'https:';
}

// ---------- 会话 ----------
// 管理员会话：登录后签发的 {type:'owner'} 令牌
export async function getOwnerSession(request, env) {
  const cookies = parseCookies(request);
  const payload = await verifyToken(cookies.fd_session, env);
  return payload && payload.type === 'owner' ? payload : null;
}

// 分享会话令牌校验（只校验令牌本身，不做分享记录是否过期判断）
export async function getShareToken(request, env, id) {
  const tokens = await getShareTokens(request, env, id);
  return tokens[0] || null;
}

export async function getShareTokens(request, env, id) {
  const cookies = parseCookies(request);
  const candidates = [];
  if (id && cookies['fd_share_' + id]) candidates.push(cookies['fd_share_' + id]);
  if (cookies.fd_share) candidates.push(cookies.fd_share); // 兼容旧会话
  if (!id) {
    for (const [name, token] of Object.entries(cookies)) {
      if (name.startsWith('fd_share_')) candidates.push(token);
    }
  }
  const out = [];
  const seen = new Set();
  for (const token of candidates) {
    if (!token || seen.has(token)) continue;
    seen.add(token);
    const payload = await verifyToken(token, env);
    if (!payload || payload.type !== 'share') continue;
    if (id && payload.sid !== id) continue;
    out.push(payload);
  }
  return out;
}
