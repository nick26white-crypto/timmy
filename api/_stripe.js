// Shared helpers for Timmy's payment API. Talks to Stripe's REST API directly (no npm deps).
// Needs one environment variable on Vercel: STRIPE_SECRET_KEY.

export const TIERS = {
  single: { name: 'Timmy: 1 full report', amount: 199, credits: 1 },
  pack3: { name: 'Timmy: 3 full reports', amount: 399, credits: 3 },
  pass30: { name: 'Timmy: unlimited reports for 30 days', amount: 699, credits: -1, days: 30 }
};

const API = 'https://api.stripe.com/v1/';

// Vercel exposes secrets on process.env; Cloudflare Pages passes them per request (see functions/api/[name].js).
export const env = k => (globalThis.__TIMMY_ENV && globalThis.__TIMMY_ENV[k]) ?? (typeof process !== 'undefined' ? process.env[k] : undefined);

function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v !== null && typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe(path, { method = 'GET', body } = {}, fetchImpl = fetch) {
  const key = env('STRIPE_SECRET_KEY');
  if (!key) throw Object.assign(new Error('Payments are not configured yet.'), { status: 503 });
  const res = await fetchImpl(API + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body ? form(body).toString() : undefined
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || 'Stripe error'), { status: 502 });
  return data;
}

export const validSid = sid => typeof sid === 'string' && /^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(sid);

export function origin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `https://${host}`;
}

// Reads a paid Checkout Session and works out what's left on it.
export async function passStatus(sid, fetchImpl) {
  const s = await stripe(`checkout/sessions/${sid}?expand[]=payment_intent`, {}, fetchImpl);
  if (s.payment_status !== 'paid') return { ok: false, reason: 'not_paid' };
  const tier = TIERS[s.metadata?.tier];
  if (!tier) return { ok: false, reason: 'unknown_tier' };
  const pi = s.payment_intent;
  const used = parseInt(pi?.metadata?.used || '0', 10) || 0;
  const expires = tier.days ? (s.created + tier.days * 86400) * 1000 : null;
  const unlimited = tier.credits < 0;
  const remaining = unlimited ? null : Math.max(0, tier.credits - used);
  const live = unlimited ? Date.now() < expires : remaining > 0;
  return { ok: true, tier: s.metadata.tier, used, remaining, unlimited, expires, live, piId: pi?.id };
}

export function send(res, status, obj) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(obj);
}
