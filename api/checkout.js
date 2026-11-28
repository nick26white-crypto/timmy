// POST /api/checkout  { tier: 'single' | 'pack3' | 'pass30' }  ->  { url }
import { TIERS, stripe, origin, send } from './_stripe.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const tierKey = req.body?.tier;
  const tier = TIERS[tierKey];
  if (!tier) return send(res, 400, { error: 'Unknown tier' });
  try {
    const base = origin(req);
    const session = await stripe('checkout/sessions', {
      method: 'POST',
      body: {
        mode: 'payment',
        success_url: `${base}/?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/?cancelled=1`,
        line_items: { 0: { quantity: 1, price_data: { currency: 'gbp', unit_amount: tier.amount, product_data: { name: tier.name } } } },
        metadata: { tier: tierKey },
        payment_intent_data: { metadata: { tier: tierKey, used: 0 } }
      }
    });
    send(res, 200, { url: session.url });
  } catch (e) {
    send(res, e.status || 500, { error: e.message });
  }
}
