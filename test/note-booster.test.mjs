// Note Booster scoring: top Substack notes (Eden, Q4 2026 outliers) should
// score well, and a typical weak note should score low with actionable tips.
await import('../public/note-booster.js');
const B = globalThis.SonaBoost;

const cases = [];
const check = (label, ok) => cases.push([label, Boolean(ok)]);

const TOP = [
  'The advice is always "pick one niche."\n\nNobody ever says "combine two and own the intersection."\n\nThat\'s where all the interesting people live.',
  'Taking a long walk every day will change your life.\n\nLiterally.\n\nLeave your phone at home. Walk without music, podcasts, or distractions. Observe your surroundings. Let your thoughts wander. Think about things you\'ve been avoiding.\n\nYou\'ll discover that some of your best thinking happens when you\'re not actively trying to think.',
  'You don\'t become a good writer by thinking about writing.\n\nYou become a good writer by writing a lot.\n\nI wrote inconsistently for 6 months before anything clicked.\n\nThere\'s no shortcut to it.\n\nWrite 100 articles and you\'ll be good. Write 10 and you\'ll be mediocre.\n\nVolume is the teacher, not time.',
];
const WEAK = 'So I just published a new post about how I think about productivity and the various systems that I have tried over the years, check it out here https://example.substack.com/p/productivity #productivity please restack!';

const top = TOP.map(t => B.score(t));
const weak = B.score(WEAK);
top.forEach((r, i) => check(`top note ${i + 1} scores at least 60 (got ${r.score})`, r.score >= 60));
check(`weak note scores under 40 (got ${weak.score})`, weak.score < 40);
check('every top note beats the weak note', top.every(r => r.score > weak.score));
check('weak note flags throat-clearing, link and begging', ['no-throat', 'no-link', 'no-beg'].every(id => weak.checks.find(c => c.id === id && !c.pass && c.tip)));
check('passing checks carry no tip', top[2].checks.filter(c => c.pass).every(c => c.tip === ''));
check('goal scores are 0..100', Object.values(top[0].goals).every(v => v >= 0 && v <= 100));
check('weights sum to 100', top[0].checks.reduce((s, c) => s + c.weight, 0) === 100);
check('empty input is safe', B.score('').score === 0);

const q = B.score(TOP[0] + '\n\nWhich two would you combine?');
check('adding an easy closing question raises comments goal', q.goals.comments > top[0].goals.comments);

const rf = B.reformat('Most people post daily. But one great note a week wins. Here is why.');
check('reformat puts hook on its own line', rf.split('\n')[0] === 'Most people post daily.' && rf.split('\n')[1] === '');
check('endings offers 2-4 questions', B.endings(TOP[2]).length >= 2 && B.endings(TOP[2]).length <= 4);

let failed = 0;
for (const [label, ok] of cases) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failed++; }
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log(`note-booster: ${cases.length} passed`);
