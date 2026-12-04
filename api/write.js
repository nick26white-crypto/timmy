// POST /api/write  { session_id | owner_code, facts, excerpt }  ->  { title, intro, sections:[{emoji,heading,body}], verdict }
// Writes the personal part of the report with an open-source model through any OpenAI-compatible host.
// Env: AI_API_KEY (required), AI_BASE_URL (default Groq), AI_MODEL (optional; otherwise the best available open-source model is picked).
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
- Weigh the WHOLE chat. The excerpt is sampled evenly across every month (see the === Month === headers) and STATS.timeline has the numbers for the entire chat, month by month (quarter by quarter for long chats). Base your read on the full arc: the last few weeks, or one dramatic week, are one part of the story, never the verdict on their own.
- Each month's excerpt deliberately includes its standout exchange (a deep talk, a row, a big plan) next to everyday ones, so drama looks more common in the excerpt than it really was. Judge how often things happen from the timeline numbers, not from how many dramatic lines you see.
Return ONLY JSON: {"title": "a witty report title using their in-jokes, max 9 words", "intro": "2-3 sentence hook", "sections": [{"emoji": "one emoji", "heading": "short punchy heading", "body": "90-140 words"}], "verdict": "one punchy closing line"}.
Write exactly 4 sections, in this spirit: decoding their private language; the roles you each think you play vs the roles you actually play; how the vibe has changed across the whole chat, from the start through the middle to now, using the timeline numbers (the highs and the wobbles); the moments that sum this chat up, drawn from different periods, not just the latest.`;


// Free AI tiers cap tokens per minute (Groq's free tier: 8,000), so the excerpt is trimmed to ~3,500 tokens.
const EXCERPT_CHARS = 10000;
function fit(text, cap) {
  const lines = text.replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').split('\n').map(l => l.slice(0, 180)).filter(Boolean);
  if (lines.join('\n').length <= cap) return lines.join('\n');
  // thin out evenly across every month (never just chop the start or the end); month headers always stay
  const head = l => l.startsWith('=== ');
  let kept = lines;
  for (let step = 2; kept.join('\n').length > cap && step < 80; step++) { let c = 0; kept = lines.filter(l => head(l) || l === '…' || c++ % step === 0); }
  return kept.join('\n').slice(0, cap);
}
const BUSY = 'Timmy\'s a bit overloaded right now 😮‍💨 Give it a minute and tap Try again.';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Open-source models, best first. Hosts retire model names, so if the preferred one is gone
// we ask the host which models this key can use and take the best match.
const PREFERRED = ['meta-llama/llama-4-maverick-17b-128e-instruct', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'meta-llama/llama-4-scout-17b-16e-instruct', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'];
let chosenModel = null;
async function pickModel(base, key) {
  const r = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } });
  const d = await r.json().catch(() => ({}));
  const ids = (d.data || []).map(m => m.id).filter(id => !/whisper|guard|tts|playai|compound|embed|vision-only/i.test(id));
  return PREFERRED.find(m => ids.includes(m)) || ids.find(id => /llama|gpt-oss|qwen|mistral|gemma|deepseek|kimi/i.test(id)) || ids[0] || null;
}
async function call(base, key, model, messages, json, reason = true) {
  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, temperature: 0.8, max_tokens: 1500, messages, ...(reason && /gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}), ...(json ? { response_format: { type: 'json_object' } } : {}) })
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d, retryAfter: parseFloat(r.headers.get('retry-after') || '0') || 0 };
}
async function complete(base, key, build) {
  let model = chosenModel || env('AI_MODEL') || PREFERRED[0], cap = EXCERPT_CHARS, messages = build(cap);
  for (let attempt = 0; attempt < 4; attempt++) {
    let r = await call(base, key, model, messages, true);
    if (!r.ok && /response_format|json/i.test(r.d?.error?.message || '')) r = await call(base, key, model, messages, false);
    if (!r.ok && /reasoning/i.test(r.d?.error?.message || '')) r = await call(base, key, model, messages, false, false);
    if (r.ok) { chosenModel = model; return { content: r.d.choices?.[0]?.message?.content || '', model }; }
    const msg = r.d?.error?.message || '';
    if (/too large|reduce your message|context length|maximum context/i.test(msg)) {
      cap = Math.floor(cap * 0.6); messages = build(cap); continue;
    }
    if (r.status === 429) { const wait = Math.min(r.retryAfter || 8, 20); if (attempt < 2) { await sleep(wait * 1000); continue; } throw Object.assign(new Error(BUSY), { status: 503 }); }
    if (/model|not found|does not exist|decommission|deprecat/i.test(msg) || r.status === 404) {
      const next = await pickModel(base, key);
      if (next && next !== model) { model = next; chosenModel = null; continue; }
    }
    throw Object.assign(new Error(BUSY), { status: 502 });
  }
  throw Object.assign(new Error(BUSY), { status: 503 });
}
function parseJSON(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  try { return JSON.parse(t); } catch (e) {}
  const m = t.match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  return null;
}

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
  const raw = String(body.excerpt ?? '').slice(0, 60000), facts = body.facts && typeof body.facts === 'object' ? JSON.stringify(body.facts).slice(0, 4500) : '{}';
  if (raw.length < 200) return send(res, 400, { error: 'Not enough chat to write about.' });
  try {
    if (!(await entitled(body))) return send(res, 402, { error: 'Unlock the report first 🔓' });
    const base = (env('AI_BASE_URL') || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
    const build = cap => [{ role: 'system', content: SYSTEM }, { role: 'user', content: `STATS (whole chat, incl. timeline):\n${facts}\n\nCHAT EXCERPT (sampled evenly across the whole chat, oldest first):\n${fit(raw, cap)}` }];
    let { content, model } = await complete(base, key, build);
    let out = parseJSON(content);
    if (!out) throw Object.assign(new Error('Timmy lost his train of thought. Try again 🙏'), { status: 502 });
    const sections = Array.isArray(out.sections) ? out.sections.slice(0, 5).map(s => ({ emoji: clean(s.emoji, 8), heading: clean(s.heading, 90), body: clean(s.body, 1400) })) : [];
    send(res, 200, { title: clean(out.title, 90), intro: clean(out.intro, 600), sections, verdict: clean(out.verdict, 240), model });
  } catch (e) {
    const friendly = [BUSY, 'Unlock the report first 🔓', 'Timmy lost his train of thought. Try again 🙏'].includes(e.message) ? e.message : BUSY;
    send(res, e.status || 500, { error: friendly });
  }
}
