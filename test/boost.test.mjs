// /api/boost: session verification, gating, and response shaping, with no
// network and no model credit (a fake Anthropic client stands in).
import crypto from 'node:crypto';

process.env.CLERK_PUBLISHABLE_KEY = 'pk_test_' + Buffer.from('clerk.example.com$').toString('base64');
const { verifySession, writeVariants, default: handler } = await import('../api/boost.js');

const cases = [];
const check = (label, ok) => cases.push([label, Boolean(ok)]);

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(claims, key = privateKey, kid = 'k1') {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64(claims);
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const now = Math.floor(Date.now() / 1000);
const iss = 'https://clerk.example.com';
const opts = { issuer: iss, keys: [jwk] };

check('valid token verifies', (await verifySession(sign({ sub: 'user_1', iss, exp: now + 60 }), opts))?.sub === 'user_1');
check('expired token rejected', !(await verifySession(sign({ sub: 'user_1', iss, exp: now - 120 }), opts)));
check('wrong issuer rejected', !(await verifySession(sign({ sub: 'user_1', iss: 'https://evil.example', exp: now + 60 }), opts)));
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
check('forged signature rejected', !(await verifySession(sign({ sub: 'user_1', iss, exp: now + 60 }, other), opts)));
check('garbage rejected', !(await verifySession('not.a.jwt', opts)));

// writeVariants with a fake client
let sent = null;
const fake = (payload, stop = 'end_turn') => ({ beta: { messages: { create: async (req) => { sent = req; return { stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(payload) }] }; } } } });
const good = { analysis: 'Strong contrarian hook.', variants: [
  { goal: 'likes', hook_type: 'Contrarian flip', text: 'Most advice says pick one niche.\n\nCombine two instead.', why: 'Sharper flip.' },
  { goal: 'comments', hook_type: 'Question', text: '  Which two would you combine?  ', why: 'Easy reply.' },
] };
let out = await writeVariants('The advice is always pick one niche.', { api: fake(good) });
check('returns analysis and trimmed variants', out.analysis && out.variants.length === 2 && out.variants[1].text === 'Which two would you combine?');
check('uses the default model with structured output', sent.model === 'claude-opus-5-5' && sent.output_config.format.type === 'json_schema');
check('note is wrapped as data', /<note>[\s\S]*<\/note>/.test(sent.messages[0].content));
out = await writeVariants('x'.repeat(30), { api: fake({}, 'refusal') });
check('refusal is reported', out.error === 'refusal');

// handler gating
function call(req) {
  return new Promise((resolve) => {
    const res = { headers: {}, code: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b }); return this; }, end(b) { resolve({ code: this.code, body: b }); } };
    handler({ method: 'POST', headers: { 'x-forwarded-for': '1.1.1.' + Math.random() }, body: { text: 'hello world, this is a note' }, ...req }, res);
  });
}
delete process.env.ANTHROPIC_API_KEY;
check('GET is refused', (await call({ method: 'GET' })).code === 405);
check('no API key → 503', (await call({})).code === 503);
process.env.ANTHROPIC_API_KEY = 'test';
check('no session → 401', (await call({})).code === 401);

let failed = 0;
for (const [label, ok] of cases) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failed++; }
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log(`boost: ${cases.length} passed`);
