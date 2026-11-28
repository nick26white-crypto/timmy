// POST /api/write  { session_id | owner_code, facts, excerpt }  ->  { title, intro, sections:[{emoji,heading,body}], verdict }
// Writes the personal part of the report with an open-source model through any OpenAI-compatible host.
// Env on Vercel: AI_API_KEY (required), AI_BASE_URL (default Groq), AI_MODEL (default Llama 3.3 70B).
// Nothing is stored or logged: the excerpt goes to the model and the answer comes straight back.
import { validSid, passStatus, stripe, send, env } from './_stripe.js';

const OWNER_HASH = '1f8658feea51d964659af64a07512aa313e87fd57f9ec767de1d309c54143bed';
const MAX_WRITES_PASS = 60;

const SYSTEM = `You are Timmy, the narrator of a paid chat report. You've just read an excerpt of a WhatsApp chat plus some stats, and you write a personal, funny, warm report for the person who uploaded it ("you").
Voice: British English, Gen-Z, cheeky but kind. Use slang naturally and sparingly (lowkey, it's giving, no cap, rent free, main character, ate, the way…, not you…). Address the reader as "you" and the other person by first name.
Make it feel like it was written about THIS chat: weave in their actual in-jokes, nicknames, catchphrases and short quotes (max 12 words each, in “curly quotes”). Name real patterns and moments you can see in the excerpt and stats.
Rules:
- Never invent events, quotes or facts that aren't in the excerpt or stats. If unsure, keep it general.
- No sexual detail. No diagnosing anyone's mental health. Don't mention drugs or alcohol use specifically; say "a rough patch" instead.
- If the chat shows real distress, self-harm, threats, coercion or abuse, drop the jokes, be gentle and say it's worth talking to someone they trust; for the UK mention Refuge's free helpline (0808 2000 247) if abuse/control is present.
- If the mode is "friend" or "family", keep it completely platonic. If anyone appears to be under 18, keep it wholesome and platonic.
- Be honest: if the signs are weak, say so kindly. Don't flatter.
Return ONLY JSON: {"title": "a witty report title using their in-jokes, max 9 words", "intro": "2-3 sentence hook", "sections": [{"emoji": "one emoji", "heading": "short punchy heading", "body": "90-140 words"}], "verdict": "one punchy closing line"}.
Write exactly 4 sections, in this spirit: decoding their private language; the roles you each think you play vs the roles you actually play; how the vibe has changed over time (the highs and the wobbles); the moment(s) that sum this chat up.`;

const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

async function entitled(body) {
  if (body.owner_code) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(body.owner_code)));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('') === OWNER_HASH;
  }
  if (!validSid(body.session_id)) return false;
  const st = await passStatus(body.session_id);
  if (!st.ok) return false;
  const s = await stripe(`payment_intents/${st.piId}`);
  const writes = parseInt(s.metadata?.writes || '0', 10) || 0;
  const allowed = st.unlimited ? (st.live ? MAX_WRITES_PASS : 0) : st.used;
  if (writes >= allowed) return false;
  await stripe(`payment_intents/${st.piId}`, { method: 'POST', body: { metadata: { writes: writes + 1 } } });
  return true;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const key = env('AI_API_KEY');
  if (!key) return send(res, 503, { error: 'The AI writer isn\'t switched on yet.' });
  const body = req.body || {};
  const excerpt = clean(body.excerpt, 60000), facts = body.facts && typeof body.facts === 'object' ? JSON.stringify(body.facts).slice(0, 12000) : '{}';
  if (excerpt.length < 200) return send(res, 400, { error: 'Not enough chat to write about.' });
  try {
    if (!(await entitled(body))) return send(res, 402, { error: 'Unlock the report first 🔓' });
    const base = (env('AI_BASE_URL') || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env('AI_MODEL') || 'llama-3.3-70b-versatile',
        temperature: 0.8, max_tokens: 1400,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `STATS:\n${facts}\n\nCHAT EXCERPT (oldest first):\n${excerpt}` }]
      })
    });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error(data?.error?.message || 'AI error'), { status: 502 });
    let out; try { out = JSON.parse(data.choices[0].message.content); } catch (e) { throw Object.assign(new Error('Timmy lost his train of thought. Try again 🙏'), { status: 502 }); }
    const sections = Array.isArray(out.sections) ? out.sections.slice(0, 5).map(s => ({ emoji: clean(s.emoji, 8), heading: clean(s.heading, 90), body: clean(s.body, 1400) })) : [];
    send(res, 200, { title: clean(out.title, 90), intro: clean(out.intro, 600), sections, verdict: clean(out.verdict, 240) });
  } catch (e) {
    send(res, e.status || 500, { error: e.message });
  }
}
