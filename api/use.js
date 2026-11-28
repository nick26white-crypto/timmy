// POST /api/use  { session_id }  ->  spends one report from a purchase. { ok, remaining, unlimited, expires }
import { validSid, passStatus, stripe, send } from './_stripe.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const sid = req.body?.session_id;
  if (!validSid(sid)) return send(res, 400, { error: 'Bad session' });
  try {
    const st = await passStatus(sid);
    if (!st.ok) return send(res, 402, { error: 'Payment not found or not completed.' });
    if (!st.live) return send(res, 402, { error: st.unlimited ? 'Your 30-day pass has ended.' : 'You\'ve used all your reports.', remaining: 0 });
    await stripe(`payment_intents/${st.piId}`, { method: 'POST', body: { metadata: { used: st.used + 1 } } });
    send(res, 200, { ok: true, remaining: st.unlimited ? null : st.remaining - 1, unlimited: st.unlimited, expires: st.expires, tier: st.tier });
  } catch (e) {
    send(res, e.status || 500, { error: e.message });
  }
}
