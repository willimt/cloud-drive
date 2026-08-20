// Pages Functions 统一异常边界：记录详细错误，但只向浏览器返回安全信息。
import { json } from './_shared/bucket.js';

export async function onRequest(context) {
  try {
    return await context.next();
  } catch (error) {
    console.error('Unhandled request error', {
      method: context.request.method,
      url: context.request.url,
      message: error && error.message,
      stack: error && error.stack,
    });
    return json({ error: '服务器内部错误，请稍后重试' }, 500);
  }
}
