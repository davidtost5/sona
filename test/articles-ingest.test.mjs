// Articles ingest: scoring rules and one full run against a fake Substack and
// a fake Supabase. No network.
import { scoreSource, baselineOf, normHost, pubHost, runArticles, SEED_HOSTS } from '../api/_articles.js';

const t = [];
const chk = (n, c) => { t.push(c); console.log(`  ${c ? 'PASS' : 'FAIL'}  ${n}`); };
const DAY = 864e5;
const NOW = Date.parse('2026-12-07T18:00:00Z');
const ago = (d) => new Date(NOW - d * DAY).toISOString();

// Shaped like www.noorman.blog's real archive on 7 Dec 2026.
const post = (slug, d, likes, extra = {}) => ({
  id: slug.length, slug, title: slug.replace(/-/g, ' '), subtitle: 'sub ' + slug, description: 'desc ' + slug,
  post_date: ago(d), reaction_count: likes, restacks: Math.round(likes / 10), comment_count: 3,
  cover_image: 'https://substack-post-media.s3.amazonaws.com/x.png', canonical_url: `https://www.noorman.blog/p/${slug}`,
  publication_id: 6241917, audience: 'everyone', type: 'newsletter',
  publishedBylines: [{ name: 'Noorman', photo_url: 'https://substackcdn.com/a.png' }], ...extra,
});
const recent = [
  post('please-stop-scrolling', 4, 151), post('most-skills-useless', 12, 79),
  post('please-start-writing', 15, 993), post('force-your-brain-to-crave', 23, 781),
  post('think-like-a-strategic-genius', 28, 85), post('get-rich', 39, 157),
  post('work-like-a-lion', 49, 46), post('dangerously-self-motivated', 65, 34),
  post('meditating-5-years', 72, 28), post('fix-attention-span', 105, 34),
  post('one-person-business', 112, 27), post('solo-creator-model', 120, 37),
  post('just-posted', 0.2, 2),
];

console.log('Scoring');
const base = baselineOf(recent, NOW);
chk('baseline ignores a post from this morning', base === 62.5 && baselineOf(recent, NOW + 10 * DAY) !== base);
const { rows } = scoreSource({ host: 'www.noorman.blog', recent, now: NOW });
const ids = rows.map((r) => r.id);
chk('the example article is a breakout', ids.includes('6241917/force-your-brain-to-crave'));
chk('"Please Start Writing" is a breakout (15.9×)', rows.find((r) => r.id.endsWith('please-start-writing')).multiple === 15.89);
chk('an average post is not', !ids.some((i) => i.endsWith('think-like-a-strategic-genius')));
chk('posts older than 60 days do not count as fresh breakouts', !ids.some((i) => i.endsWith('dangerously-self-motivated')));
chk('rows carry cover, likes, restacks and the author', rows.every((r) => r.cover_url && r.likes && r.restacks && r.author_name === 'Noorman'));
const top = [post('get-rich-2025', 362, 824)];
chk('an old top post with a big margin is kept', scoreSource({ host: 'x', recent, top, now: NOW }).rows.some((r) => r.id.endsWith('get-rich-2025')));
chk('three posts are not a baseline', scoreSource({ host: 'x', recent: recent.slice(0, 3), now: NOW }).rows.length === 0);
chk('podcast episodes are skipped', scoreSource({ host: 'x', recent: recent.map((p) => ({ ...p, type: 'podcast' })), now: NOW }).rows.length === 0);

console.log('Hosts');
chk('bare name becomes a substack host', normHost('alexanderomance') === 'alexanderomance.substack.com');
chk('URLs are reduced to the host', normHost('https://www.noorman.blog/p/how-to') === 'www.noorman.blog');
chk('custom domain wins', pubHost({ subdomain: 'noorman', custom_domain: 'www.noorman.blog' }) === 'www.noorman.blog');
chk('junk is refused', normHost('evil.com/<script>') === 'evil.com' && normHost('a b') === '');
const seedSet = new Set(SEED_HOSTS);
chk('both example publications are seeds', seedSet.has('alexanderomance.substack.com') && seedSet.has('www.noorman.blog'));

// ─── A fake Supabase: enough of the query builder for runArticles ───
function fakeDb() {
  const tables = { article_sources: [], articles: [], article_crawl: [] };
  const keyOf = { article_sources: 'host', articles: 'id', article_crawl: 'id' };
  function q(name) {
    const st = { name, filters: [], op: 'select' };
    const rowsNow = () => tables[name].filter((r) => st.filters.every((f) => f(r)));
    const b = {
      select() { if (st.op !== 'delete') st.op = st.op === 'select' ? 'select' : st.op; st.returning = true; return b; },
      eq(k, v) { st.filters.push((r) => r[k] === v); return b; },
      lt(k, v) { st.filters.push((r) => r[k] != null && r[k] < v); return b; },
      order(k, o) { st.order = [k, o]; return b; },
      limit(n) { st.limit = n; return b; },
      maybeSingle() { st.single = true; return b; },
      upsert(rows, opt = {}) {
        const k = keyOf[name];
        for (const r of [].concat(rows)) {
          const i = tables[name].findIndex((x) => x[k] === r[k]);
          if (i < 0) tables[name].push({ active: true, fails: 0, ...r });
          else if (!opt.ignoreDuplicates) tables[name][i] = { ...tables[name][i], ...r };
        }
        st.op = 'done'; return b;
      },
      update(patch) { st.op = 'update'; st.patch = patch; return b; },
      delete() { st.op = 'delete'; return b; },
      then(res, rej) {
        try {
          if (st.op === 'update') { rowsNow().forEach((r) => Object.assign(r, st.patch)); return Promise.resolve({ error: null }).then(res, rej); }
          if (st.op === 'delete') { const gone = rowsNow(); tables[name] = tables[name].filter((r) => !gone.includes(r)); return Promise.resolve({ data: gone, error: null }).then(res, rej); }
          if (st.op === 'done') return Promise.resolve({ error: null }).then(res, rej);
          let out = rowsNow();
          if (st.order) { const [k] = st.order; out = [...out].sort((a, z) => (a[k] == null ? -1 : z[k] == null ? 1 : a[k] < z[k] ? -1 : 1)); }
          if (st.limit) out = out.slice(0, st.limit);
          return Promise.resolve({ data: st.single ? out[0] || null : out, error: null }).then(res, rej);
        } catch (e) { return Promise.reject(e).then(res, rej); }
      },
    };
    return b;
  }
  return { tables, from: q };
}

function fakeFetch(calls) {
  return async (url) => {
    calls.push(url);
    const json = (v) => ({ ok: true, status: 200, json: async () => v });
    if (url.includes('/category/public/')) return json({ publications: [{ id: 99, subdomain: 'newwriter', name: 'New Writer' }], more: true });
    if (url.includes('/recommendations/from/')) return json([{ recommendedPublication: { id: 77, subdomain: 'kevinszabo2', name: 'Rec' } }]);
    if (url.startsWith('https://www.noorman.blog/')) return json({ posts: url.includes('sort=top') ? [] : recent });
    if (url.startsWith('https://deepfix.substack.com/')) return { ok: false, status: 404, json: async () => ({}) };
    return json({ posts: [] });
  };
}

console.log('One run');
const db = fakeDb();
const calls = [];
const stats = await runArticles({ supabase: db, fetchImpl: fakeFetch(calls), now: NOW, rules: { ...(await import('../api/_articles.js')).RULES, batch: 60 } });
chk('seeds were added', db.tables.article_sources.filter((s) => s.origin === 'seed').length === SEED_HOSTS.length);
chk('a category page was crawled', db.tables.article_sources.some((s) => s.host === 'newwriter.substack.com'));
chk('breakouts were written', db.tables.articles.some((a) => a.id === '6241917/force-your-brain-to-crave') && stats.written >= 2);
chk('a publication that broke out snowballs into its recommendations', db.tables.article_sources.some((s) => s.host === 'kevinszabo2.substack.com' && s.origin === 'recommended'));
const nm = db.tables.article_sources.find((s) => s.host === 'www.noorman.blog');
chk('checked sources record baseline and time', nm.baseline === 62.5 && nm.last_checked && nm.pub_id === 6241917);
const df = db.tables.article_sources.find((s) => s.host === 'deepfix.substack.com');
chk('a failing source counts a failure, others continue', df.fails === 1 && stats.failed.some((f) => f.host === 'deepfix.substack.com'));
chk('the crawl cursor advanced', db.tables.article_crawl[0].cursor === 1);

const failed = t.filter((x) => !x).length;
console.log(failed ? `\n${failed} failed` : `\nAll ${t.length} passed`);
process.exit(failed ? 1 : 0);
