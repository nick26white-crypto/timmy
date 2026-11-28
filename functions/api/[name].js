// Cloudflare Pages adapter: runs the same handlers in /api on Cloudflare's free tier.
import checkout from '../../api/checkout.js';
import status from '../../api/status.js';
import use from '../../api/use.js';
import write from '../../api/write.js';

const HANDLERS = { checkout, status, use, write };

export async function onRequest(ctx) {
  const handler = HANDLERS[ctx.params.name];
  if (!handler) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  globalThis.__TIMMY_ENV = ctx.env;
  const url = new URL(ctx.request.url);
  let body = {};
  if (ctx.request.method === 'POST') { try { body = await ctx.request.json(); } catch (e) { body = {}; } }
  const req = { method: ctx.request.method, body, query: Object.fromEntries(url.searchParams), headers: { host: url.host, 'x-forwarded-host': url.host } };
  let code = 200, payload = '{}';
  const headers = { 'Content-Type': 'application/json' };
  const res = { setHeader(k, v) { headers[k] = v; }, status(c) { code = c; return res; }, json(d) { payload = JSON.stringify(d); return res; } };
  await handler(req, res);
  return new Response(payload, { status: code, headers });
}
