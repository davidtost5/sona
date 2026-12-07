// Articles feed ingest: finds Substack articles that beat their own author's
// average, across a growing pool of publications.
//
// Not its own function (Vercel Hobby caps us at 12, and api/ is full). It runs
// inside api/ingest.js when called with ?job=articles, which vercel.json
// rewrites from /api/ingest-articles and fires from several daily crons, so the
// pool is worked through a slice at a time all day long.
//
// Every run does three small things inside one time budget:
//   1. Discover  one page of a Substack category leaderboard, plus the
//                recommendations of a few publications that just produced a
//                breakout. New hosts join article_sources.
//   2. Check     the sources that were checked longest ago: their newest 25
//                posts (and, every two weeks, their top posts).
//   3. Score     each post against the median likes of that publication. Posts
//                that clear the bar are upserted into `articles`.
//
// All endpoints are public and unauthenticated:
//   https://<host>/api/v1/archive?sort=new|top&limit=25
//   https://substack.com/api/v1/category/public/<id>/all?page=N
//   https://substack.com/api/v1/recommendations/from/<publication_id>

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const DAY = 864e5;

// Publications to start from. Weighted to the self-improvement, psychology and
// productivity writers Sona's readers study. The first two are the examples
// David gave. Everything else is found by the crawl.
export const SEED_HOSTS = [
  'alexanderomance.substack.com', 'www.noorman.blog', 'letters.hussainibarra.org',
  'myleik.substack.com', 'underthesun.marquisegold.co', 'deepfix.substack.com',
  'thepsychologyofyour20s.substack.com', 'yungpueblo.substack.com', 'estherperel.substack.com',
  'morebetterthinking.substack.com', 'letters.thedankoe.com', 'www.stoicwisdoms.com',
  'wisewealthy.dariusforoux.com', 'quietdisciplined.substack.com', 'timdenning.substack.com',
  'neurosciencewellness.substack.com', 'www.experimental-history.com', 'www.henrikkarlsson.xyz',
  'news.hiddenbrain.org', 'www.robkhenderson.com', 'secretsofadulthood.substack.com',
  'kevinszabo.substack.com', 'taylinsimmonds.substack.com', 'landonpoburan.substack.com',
  'postanly.substack.com', 'ixcarus.substack.com', 'sahilbloom.substack.com',
  'hussainmakke.substack.com', 'writebuildscale.substack.com', 'natalieoneill.substack.com',
  'mattgiaro.substack.com', 'buildtolaunch.substack.com', 'noahpinion.substack.com',
  'oneusefulthing.substack.com',
];

// Top-level Substack categories (subcategory ids return nothing):
// Philosophy, Health & Wellness, Science, Business, Literature, Culture.
export const CATEGORIES = [114, 355, 134, 62, 339, 96];
const CATEGORY_PAGES = 20;

export const RULES = {
  batch: 36,              // sources checked per run
  concurrency: 9,
  freshDays: 60,          // newest-posts window that can count as a breakout
  minMultiple: 2,         // vs the publication's median
  minLikes: 10,
  topMinMultiple: 3,      // all-time posts need a bigger margin
  topMinLikes: 30,
  topEveryDays: 14,
  recsEveryDays: 30,
  recsPerRun: 4,
  maxFails: 5,
  pruneAfterDays: 120,
};

export function normHost(input) {
  let s = String(input || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  if (!s) return '';
  if (!s.includes('.')) s += '.substack.com';
  return /^[a-z0-9.-]+$/.test(s) ? s : '';
}

export function pubHost(p) {
  if (!p) return '';
  return normHost(p.custom_domain || (p.subdomain ? p.subdomain + '.substack.com' : ''));
}

export function median(nums) {
  const s = nums.filter((n) => n > 0).sort((a, b) => a - b);
  if (!s.length) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Baseline from posts that have had three days to collect likes. A post from
// this morning would drag the median down and inflate every multiple.
export function baselineOf(posts, now = Date.now()) {
  const settled = posts.filter((p) => now - Date.parse(p.post_date) >= 3 * DAY);
  const pool = settled.length >= 5 ? settled : posts;
  return median(pool.map((p) => p.reaction_count || 0));
}

function clean(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return max && t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

export function toRow(p, host, baseline, pubName) {
  const byline = (p.publishedBylines || [])[0] || {};
  const subtitle = clean(p.subtitle, 280);
  const desc = clean(p.description, 400);
  const body = clean(p.truncated_body_text, 400);
  const likes = p.reaction_count || 0;
  return {
    // Keyed by publication, not host: the same publication can be reached as
    // name.substack.com and as its custom domain.
    id: p.publication_id ? `${p.publication_id}/${p.slug || p.id}` : `${host}/${p.slug || p.id}`,
    host,
    pub_name: pubName || null,
    author_name: byline.name || pubName || host.split('.')[0],
    author_photo: byline.photo_url || null,
    title: clean(p.title, 300),
    subtitle: subtitle || null,
    excerpt: (desc && desc !== subtitle ? desc : body || desc) || null,
    url: p.canonical_url || `https://${host}/p/${p.slug}`,
    cover_url: p.cover_image || null,
    published_at: p.post_date,
    likes,
    restacks: p.restacks || 0,
    comments: p.comment_count || 0,
    baseline: baseline || null,
    multiple: baseline ? Math.round((likes / baseline) * 100) / 100 : null,
    paid: p.audience === 'only_paid',
    updated_at: new Date().toISOString(),
  };
}

// The newest posts and (sometimes) the top posts of one publication, scored.
export function scoreSource({ host, recent, top = [], pubName, now = Date.now() }) {
  const posts = recent.filter((p) => p && p.post_date && p.title && p.type !== 'podcast');
  const baseline = baselineOf(posts, now);
  if (!baseline || posts.length < 4) return { baseline, rows: [] };   // one post is not a baseline
  const rows = new Map();
  for (const p of posts) {
    const likes = p.reaction_count || 0;
    if (now - Date.parse(p.post_date) > RULES.freshDays * DAY) continue;
    if (likes < RULES.minLikes || likes / baseline < RULES.minMultiple) continue;
    const r = toRow(p, host, baseline, pubName); rows.set(r.id, r);
  }
  for (const p of top) {
    if (!p || !p.post_date || !p.title) continue;
    const likes = p.reaction_count || 0;
    if (likes < RULES.topMinLikes || likes / baseline < RULES.topMinMultiple) continue;
    const r = toRow(p, host, baseline, pubName); rows.set(r.id, r);
  }
  return { baseline, rows: [...rows.values()] };
}

function postsOf(data) {
  const posts = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : null);
  if (!posts) throw new Error('Unexpected archive format');
  return posts;
}

export async function runArticles({ supabase, fetchImpl = fetch, now = Date.now(), budgetMs = 8000, rules = RULES }) {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const getJson = async (url) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(1500, Math.min(6000, left())));
    try {
      const res = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`${res.status} from ${url.slice(0, 70)}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  const stats = { checked: 0, written: 0, discovered: 0, failed: [], pruned: 0 };
  const iso = (t) => new Date(t).toISOString();

  // 1. Seeds (no-op once they exist) and one leaderboard page.
  await supabase.from('article_sources')
    .upsert(SEED_HOSTS.map((host) => ({ host, origin: 'seed' })), { onConflict: 'host', ignoreDuplicates: true });
  try {
    const { data: cur } = await supabase.from('article_crawl').select('cursor').eq('id', 1).maybeSingle();
    const cursor = (cur && cur.cursor) || 0;
    const cat = CATEGORIES[cursor % CATEGORIES.length];
    const page = Math.floor(cursor / CATEGORIES.length) % CATEGORY_PAGES;
    const d = await getJson(`https://substack.com/api/v1/category/public/${cat}/all?page=${page}`);
    const found = (d.publications || []).map((p) => ({ host: pubHost(p), name: p.name || null, pub_id: p.id || null, origin: 'category' })).filter((r) => r.host);
    if (found.length) {
      await supabase.from('article_sources').upsert(found, { onConflict: 'host', ignoreDuplicates: true });
      stats.discovered += found.length;
    }
    await supabase.from('article_crawl').upsert({ id: 1, cursor: (cursor + 1) % (CATEGORIES.length * CATEGORY_PAGES), updated_at: iso(now) });
  } catch (e) {
    stats.failed.push({ host: 'category crawl', error: e.message });
  }

  // 2. The sources checked longest ago.
  const { data: due, error: dueErr } = await supabase.from('article_sources')
    .select('host,name,pub_id,top_checked,recs_checked,fails')
    .eq('active', true).order('last_checked', { ascending: true, nullsFirst: true }).limit(rules.batch);
  if (dueErr) throw new Error('Sources read failed: ' + dueErr.message);

  const results = [];
  for (let i = 0; i < (due || []).length && left() > 2500; i += rules.concurrency) {
    const batch = due.slice(i, i + rules.concurrency);
    const settled = await Promise.allSettled(batch.map(async (src) => {
      const wantTop = !src.top_checked || now - Date.parse(src.top_checked) > rules.topEveryDays * DAY;
      const [recentData, topData] = await Promise.all([
        getJson(`https://${src.host}/api/v1/archive?sort=new&limit=25`),
        wantTop ? getJson(`https://${src.host}/api/v1/archive?sort=top&limit=12`).catch(() => null) : null,
      ]);
      const recent = postsOf(recentData);
      const top = topData ? postsOf(topData) : [];
      const scored = scoreSource({ host: src.host, recent, top, pubName: src.name, now });
      const pubId = src.pub_id || (recent[0] && recent[0].publication_id) || null;
      return { src, pubId, wantTop, ...scored };
    }));
    settled.forEach((r, n) => {
      const src = batch[n];
      if (r.status === 'fulfilled') results.push(r.value);
      else {
        stats.failed.push({ host: src.host, error: r.reason && r.reason.message });
        results.push({ src, failed: true });
      }
    });
  }
  stats.checked = results.filter((r) => !r.failed).length;

  // 3. Write breakouts.
  const rows = new Map();
  for (const r of results) for (const row of r.rows || []) rows.set(row.id, row);
  if (rows.size) {
    const { error } = await supabase.from('articles').upsert([...rows.values()], { onConflict: 'id' });
    if (error) throw new Error('Articles write failed: ' + error.message);
    stats.written = rows.size;
  }

  // Snowball: publications that just broke out recommend similar writers.
  const recFrom = results
    .filter((r) => !r.failed && r.pubId && (r.rows || []).length &&
      (!r.src.recs_checked || now - Date.parse(r.src.recs_checked) > rules.recsEveryDays * DAY))
    .slice(0, rules.recsPerRun);
  const recDone = new Set();
  if (recFrom.length && left() > 1500) {
    const recs = await Promise.allSettled(recFrom.map((r) => getJson(`https://substack.com/api/v1/recommendations/from/${r.pubId}`)));
    const found = [];
    recs.forEach((x, n) => {
      if (x.status !== 'fulfilled' || !Array.isArray(x.value)) return;
      recDone.add(recFrom[n].src.host);
      for (const item of x.value) {
        const p = item && item.recommendedPublication;
        const host = pubHost(p);
        if (host) found.push({ host, name: p.name || null, pub_id: p.id || null, origin: 'recommended' });
      }
    });
    if (found.length) {
      await supabase.from('article_sources').upsert(found, { onConflict: 'host', ignoreDuplicates: true });
      stats.discovered += found.length;
    }
  }

  // Bookkeeping, one update per source. A source that keeps failing (moved,
  // deleted, not Substack) is retired rather than retried forever.
  await Promise.allSettled(results.map((r) => {
    const patch = r.failed
      ? { last_checked: iso(now), fails: (r.src.fails || 0) + 1, active: (r.src.fails || 0) + 1 < rules.maxFails }
      : {
          last_checked: iso(now), fails: 0, baseline: r.baseline || null, pub_id: r.pubId,
          ...(r.wantTop ? { top_checked: iso(now) } : {}),
          ...(recDone.has(r.src.host) ? { recs_checked: iso(now) } : {}),
        };
    return supabase.from('article_sources').update(patch).eq('host', r.src.host);
  }));

  // Keep the table small: old posts that were only modest breakouts go.
  try {
    const cutoff = iso(now - rules.pruneAfterDays * DAY);
    const { data: gone } = await supabase.from('articles').delete()
      .lt('published_at', cutoff).lt('multiple', rules.topMinMultiple).select('id');
    stats.pruned = (gone || []).length;
  } catch (_) { /* optional */ }

  stats.ms = Date.now() - started;
  return stats;
}
