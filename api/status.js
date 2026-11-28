// GET /api/status?session_id=cs_...  ->  what's left on a purchase (doesn't use anything)
import { validSid, passStatus, send } from './_stripe.js';

export default async function handler(req, res) {
  const sid = req.query?.session_id;
  if (!validSid(sid)) return send(res, 400, { error: 'Bad session' });
  try {
    const st = await passStatus(sid);
    if (!st.ok) return send(res, 402, { error: 'Payment not found or not completed.' });
    const { tier, remaining, unlimited, expires, live } = st;
    send(res, 200, { tier, remaining, unlimited, expires, live });
  } catch (e) {
    send(res, e.status || 500, { error: e.message });
  }
}
