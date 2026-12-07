// POST /api/boost  { text }  →  { analysis, variants: [{ goal, hook_type, text, why }] }
//
// Note Booster's AI half: reads why a Substack note works and writes sharper
// variants, each aimed at one outcome (comments, restacks, likes,
// subscribers). The free score lives in the browser (public/note-booster.js);
// this endpoint is the only part that spends model credit, so it is gated:
//
//   1. A signed-in Clerk session (Bearer token, verified here against Clerk's
//      JWKS; the issuer comes from the publishable key, so no extra env var).
//   2. When BOOST_PAID_ONLY is not "false" (the default), an active or trialing
//      Polar subscription for the user's email. Needs CLERK_SECRET_KEY to look
//      the email up, and SUPABASE_SERVICE_ROLE_KEY to read `subscriptions`.
//   3. A per-user daily cap (BOOST_DAILY_LIMIT, default 30) and a per-IP limit.
//      Both are per warm instance, like api/_rate-limit.js.
//
// Env: ANTHROPIC_API_KEY (required), BOOST_MODEL (default claude-opus-5-5).

import Anthropic from '@anthropic-ai/sdk';
import crypto from 'crypto';
import { supabase } from './_supabase.js';
import { rateLimit, tooMany } from './_rate-limit.js';

const MODEL = process.env.BOOST_MODEL || 'claude-opus-5-5';
const MAX_CHARS = 3000;

// ─── Clerk session verification ───

function clerkIssuer() {
  const pk = process.env.CLERK_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || '';
  const m = pk.match(/^pk_(?:live|test)_(.+)$/);
  if (!m) return null;
  try {
    const host = Buffer.from(m[1], 'base64').toString('utf8').replace(/\$$/, '');
    return host ? `https://${host}` : null;
  } catch (_) { return null; }
}

const jwksCache = { at: 0, keys: [] };
async function jwks(issuer) {
  if (Date.now() - jwksCache.at < 10 * 60 * 1000 && jwksCache.keys.length) return jwksCache.keys;
  const r = await fetch(`${issuer}/.well-known/jwks.json`);
  if (!r.ok) throw new Error(`jwks ${r.status}`);
  const j = await r.json();
  jwksCache.at = Date.now();
  jwksCache.keys = Array.isArray(j.keys) ? j.keys : [];
  return jwksCache.keys;
}

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

export async function verifySession(token, { issuer = clerkIssuer(), keys } = {}) {
  if (!token || !issuer) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, claims;
  try { header = b64json(parts[0]); claims = b64json(parts[1]); } catch (_) { return null; }
  if (header.alg !== 'RS256') return null;
  const jwk = (keys || await jwks(issuer)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== issuer) return null;
  if (typeof claims.exp !== 'number' || claims.exp + 10 < now) return null;
  if (typeof claims.nbf === 'number' && claims.nbf - 10 > now) return null;
  return typeof claims.sub === 'string' && claims.sub ? claims : null;
}

// ─── Plan check ───

async function hasPaidPlan(userId) {
  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret || !supabase) return { ok: false, reason: 'unconfigured' };
  const r = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  if (!r.ok) return { ok: false, reason: 'lookup' };
  const u = await r.json();
  const emails = (u.email_addresses || []).map((e) => String(e.email_address || '').toLowerCase()).filter(Boolean);
  if (!emails.length) return { ok: false, reason: 'no-email' };
  const { data, error } = await supabase.from('subscriptions')
    .select('status, email').in('status', ['active', 'trialing']);
  if (error) return { ok: false, reason: 'lookup' };
  const paid = (data || []).some((row) => emails.includes(String(row.email || '').toLowerCase()));
  return { ok: paid, reason: paid ? '' : 'free' };
}

// ─── Per-user daily cap (per warm instance) ───

const daily = new Map(); // userId -> { day, n }
function overDailyCap(userId) {
  const limit = Number(process.env.BOOST_DAILY_LIMIT || 30);
  const day = new Date().toISOString().slice(0, 10);
  const rec = daily.get(userId);
  if (!rec || rec.day !== day) { daily.set(userId, { day, n: 1 }); return false; }
  if (rec.n >= limit) return true;
  rec.n++;
  return false;
}

// ─── Prompt ───
// Built from the research in note-booster.js's header plus Eden's top
// Substack notes (Q4 2026 outliers). Kept stable so it caches.

export const SYSTEM = `You are Sona's note editor. You help Substack writers make a Substack Note travel further: more likes, restacks, comments and new subscribers.

What the evidence says about Substack Notes (use it, don't recite it):
- Hook TYPE alone (question, number, opening with "I") barely predicts performance across millions of notes. What the top notes share is one short, standalone first line with tension: a claim a reader could push back on, a reversal of common advice, or a concrete specific. Then a blank line.
- Top notes are short: roughly 170-280 characters, rarely over 400. One idea per line, blank lines between beats.
- A turn halfway ("Nobody ever says...", "But...", "Instead...") gives the reader a reason to keep going.
- Restacks now drive distribution. People restack a line they want to be seen agreeing with: short, quotable, opinionated, under 14 words, usually the last line.
- Comments come from a direct, low-effort question with an obvious answer format (a number, one word, A or B, "what would you add?"), not from cleverness.
- Subscribers come from a specific promise of more: a concrete detail that shows earned experience, and a light pointer to what the writer publishes. Never a hard sell.
- Hurts: throat-clearing openers ("So...", "Quick thought", "I just published"), raw links in the body, hashtags, begging for likes or restacks, walls of text.

Examples of notes that outperformed their author's baseline 4-8x this quarter:
1) The advice is always "pick one niche."\\n\\nNobody ever says "combine two and own the intersection."\\n\\nThat's where all the interesting people live.
2) You don't become a good writer by thinking about writing.\\n\\nYou become a good writer by writing a lot.\\n\\nI wrote inconsistently for 6 months before anything clicked.\\n\\nVolume is the teacher, not time.
3) Taking a long walk every day will change your life.\\n\\nLiterally.\\n\\nLeave your phone at home. [...]\\n\\nYou'll discover that some of your best thinking happens when you're not actively trying to think.

Your job, given one note:
- "analysis": 2-3 plain sentences on why the note works or doesn't (hook, structure, the emotional pull, format). Be specific to this note.
- "variants": exactly 5 rewrites, in this order of goal: "likes", "restacks", "comments", "subscribers", and one more "likes" variant that takes the boldest contrarian angle the idea supports.
  - Keep the writer's idea, facts, voice and language. Never invent statistics, results, credentials or personal stories that aren't in the original. If a variant needs a specific the original lacks, use a bracketed placeholder like [your number].
  - Each variant: first line 12 words or fewer, on its own line; 120-400 characters total; plain text with line breaks; no hashtags, no emojis unless the original uses them, no links.
  - "hook_type": 1-3 words naming the hook move (e.g. "Contrarian flip", "Concrete number", "Reframe").
  - "why": one sentence on what this version changes and why it should help its goal.
- Write in the same language as the note.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['analysis', 'variants'],
  properties: {
    analysis: { type: 'string' },
    variants: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['goal', 'hook_type', 'text', 'why'],
        properties: {
          goal: { type: 'string', enum: ['likes', 'restacks', 'comments', 'subscribers'] },
          hook_type: { type: 'string' },
          text: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
  },
};

let client = null;
function anthropic() {
  if (!client) client = new Anthropic();
  return client;
}

export async function writeVariants(text, { api = anthropic() } = {}) {
  const response = await api.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: `Here is the note:\n\n<note>\n${text}\n</note>` }],
  });
  if (response.stop_reason === 'refusal') return { error: 'refusal' };
  const block = (response.content || []).find((b) => b.type === 'text');
  if (!block) return { error: 'empty' };
  let parsed;
  try { parsed = JSON.parse(block.text); } catch (_) { return { error: 'parse' }; }
  const variants = (parsed.variants || [])
    .filter((v) => v && typeof v.text === 'string' && v.text.trim())
    .slice(0, 6)
    .map((v) => ({ goal: v.goal, hook_type: String(v.hook_type || ''), text: v.text.trim(), why: String(v.why || '') }));
  if (!variants.length) return { error: 'empty' };
  return { analysis: String(parsed.analysis || ''), variants };
}

// ─── Handler ───

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const WINDOW = 60 * 1000;
  if (tooMany(res, rateLimit(req, 'boost', { windowMs: WINDOW, perIp: 6, global: 120 }), WINDOW,
    'Too many requests. Give it a minute.')) return;

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(503).json({ error: 'AI variants are not switched on yet. The score and fixes still work.' });
  }

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  let claims = null;
  try { claims = await verifySession(token); } catch (e) { console.error('[boost] verify', e.message); }
  if (!claims) return res.status(401).json({ error: 'Sign in to write variants.' });

  if (process.env.BOOST_PAID_ONLY !== 'false') {
    let plan;
    try { plan = await hasPaidPlan(claims.sub); } catch (e) { plan = { ok: false, reason: 'lookup' }; }
    if (!plan.ok) {
      if (plan.reason === 'unconfigured' || plan.reason === 'lookup') {
        console.error('[boost] plan check unavailable:', plan.reason);
        return res.status(503).json({ error: 'Could not check your plan right now. Try again in a minute.' });
      }
      return res.status(402).json({ error: 'AI variants are part of the Creator plan.' });
    }
  }

  if (overDailyCap(claims.sub)) {
    return res.status(429).json({ error: 'You have hit today’s limit for AI variants. It resets at midnight UTC.' });
  }

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch (_) { return {}; } })() : (req.body || {});
  const text = String(body.text || '').trim();
  if (text.length < 20) return res.status(400).json({ error: 'Paste a note first (at least a sentence).' });
  if (text.length > MAX_CHARS) return res.status(400).json({ error: `Notes over ${MAX_CHARS} characters are posts. Trim it down first.` });

  try {
    const out = await writeVariants(text);
    if (out.error === 'refusal') return res.status(422).json({ error: 'Claude declined to rewrite this note.' });
    if (out.error) return res.status(502).json({ error: 'Could not write variants right now. Try again.' });
    return res.status(200).json(out);
  } catch (e) {
    console.error('[boost] model call failed', e.status || '', e.message);
    return res.status(502).json({ error: 'Could not write variants right now. Try again.' });
  }
}
