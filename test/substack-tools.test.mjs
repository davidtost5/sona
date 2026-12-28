// The free Substack tools: name generator, earnings calculator, image checker.
//   node test/substack-tools.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const file = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ctx = {}; ctx.globalThis = ctx;
vm.runInNewContext(file('../public/substack-tools.js'), ctx);
const T = ctx.SonaTools;

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const near = (a, b, e = 0.005) => Math.abs(a - b) < e;

// ── Names
const set = T.names({ topic: 'personal finance' });
ok('makes 12 names', set.length === 12, String(set.length));
ok('names are unique', new Set(set.map((n) => n.name)).size === set.length);
ok('no unfilled slots', set.every((n) => !/[{}]/.test(n.name)));
ok('topic is title-cased', set.some((n) => n.name.includes('Personal Finance')));
ok('no name or audience patterns without them', set.every((n) => !/^ on |from $| for $/.test(n.name)));
ok('acronyms keep their capitals', T.names({ topic: 'AI for teachers' })[0].name.includes('AI for Teachers'));
ok('personal style uses the name', T.names({ topic: 'food', name: 'maya', style: 'personal' }).every((n) => /Maya/.test(n.name)));
ok('personal style without a name gives nothing to fill', T.names({ topic: 'food', style: 'personal' }).length === 0);
ok('a new seed gives a new order', T.names({ topic: 'food', seed: 1 }).map((n) => n.name).join() !== T.names({ topic: 'food', seed: 2 }).map((n) => n.name).join());
ok('the same seed repeats', T.names({ topic: 'food', seed: 3 }).map((n) => n.name).join() === T.names({ topic: 'food', seed: 3 }).map((n) => n.name).join());
ok('empty topic gives nothing', T.names({ topic: '  ' }).length === 0);
ok('markup is stripped', !/[<>]/.test(T.names({ topic: '<b>food</b>' })[0].name));
ok('address has no spaces, hyphens or accents', T.address('Café & Five-Minute Food') === 'cafeandfiveminutefood', T.address('Café & Five-Minute Food'));

// ── Earnings: 100 people at $5 a month, by hand:
// $500 gross; Substack $50; Stripe 3.4% = $17 plus 100 × $0.30 = $30.
const e = T.earnings({ subscribers: 100, monthly: 5, annualShare: 0 });
ok('gross', near(e.grossMonthly, 500));
ok('Substack takes 10%', near(e.substack / 12, 50));
ok('Stripe takes 3.4% plus 30 cents each', near(e.stripe / 12, 47), String(e.stripe / 12));
ok('you keep the rest', near(e.netMonthly, 403), String(e.netMonthly));
ok('parts add up', near(e.gross, e.net + e.substack + e.stripe));
// One annual payment a year means one 30-cent fee, not twelve.
const y = T.earnings({ subscribers: 1, annual: 50, monthly: 5, annualShare: 1 });
ok('annual plan pays one fixed fee', near(y.net, 50 - 5 - 1.7 - 0.3), String(y.net));
ok('annual plans keep a larger share', y.keep > e.keep);
ok('no subscribers is zero, not NaN', T.earnings({ subscribers: 0, monthly: 5 }).net === 0 && T.earnings({}).keep === 0);
ok('bad input is ignored', T.earnings({ subscribers: 'abc', monthly: -4 }).net === 0);
ok('a blank yearly price falls back to ten months', near(T.earnings({ subscribers: 1, monthly: 5, annual: '', annualShare: 1 }).gross, 50));
ok('break-even is price over 10%', near(T.breakEven(59), 590));

// ── Images
const by = (w, h) => Object.fromEntries(T.checkImage(w, h).map((r) => [r.id, r.status]));
ok('1456 × 1048 is the ideal preview', by(1456, 1048).preview === 'yes');
ok('420 × 300 is allowed but soft', by(420, 300).preview === 'crop');
ok('300 × 200 is too small for a preview', by(300, 200).preview === 'no');
ok('256 square works as a logo, not a cover', by(256, 256).logo === 'yes' && by(256, 256).cover === 'no');
ok('1344 × 256 is a wordmark', by(1344, 256).wordmark === 'yes');
ok('a photo is not a wordmark', by(1456, 1048).wordmark === 'crop');
ok('wider than 21:4 is not', by(2000, 256).wordmark === 'crop');
ok('a wide photo is cropped as a cover', by(1600, 900).cover === 'crop');
ok('no size gives nothing', T.checkImage(0, 0).length === 0);

// ── The pages must say what the code does
const page = (n) => file(`../public/${n}.html`);
const calc = page('substack-earnings-calculator');
const row = (subs, price) => Math.round(T.earnings({ subscribers: subs, monthly: price, annualShare: 0 }).netMonthly).toLocaleString('en-US');
ok('the table on the calculator page matches the calculator',
  [[100, 5], [100, 10], [500, 8], [1000, 5], [1000, 10]].every(([s, p]) => calc.includes(`data-s="${s}" data-p="${p}">$${row(s, p)}<`)));
ok('the starting figure on the page is what the calculator gives',
  calc.includes(`id="ec-net">$${T.earnings({ subscribers: 100, monthly: 5, annual: 50, annualShare: 0.3 }).netMonthly.toFixed(2)}<`));
const sizes = page('substack-image-sizes');
ok('the image page lists every size the checker uses',
  T.IMAGES.every((i) => sizes.includes(`${i.w.toLocaleString('en-US')} × ${i.h.toLocaleString('en-US')}`)));

console.log(`\n  ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
