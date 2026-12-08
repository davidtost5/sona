// Ingest real outliers into the Discover feed — with no API keys.
//
// Two sources, both free and unauthenticated:
//
//   YouTube   the public RSS feed every channel publishes. 15 recent videos
//             with view counts.
//               https://www.youtube.com/feeds/videos.xml?channel_id=UC...
//
//   Substack  the archive JSON every publication exposes. Carries
//             reaction_count, restacks and comment_count.
//               https://<pub>.substack.com/api/v1/archive?sort=new
//
//             Note the RSS feed is NOT usable here: it has no engagement data
//             at all, so there is nothing to compute a multiple from. The words
//             "like" and "restack" appear in it only as button labels.
//
// Both score a post against its own author's median rather than an absolute
// number, because an outlier is only meaningful relative to a baseline. 10x a
// channel's median is a real outlier; a big raw number is just a big account.
//
//   GET  ?handles=@a,@b&substacks=x,y   → preview, writes nothing
//   POST same + x-admin-key             → writes
//   GET  with a Vercel Cron bearer      → writes (the daily run)
//
// Runs daily at 06:00 UTC (vercel.json). New posts are upserted; ingested
// posts first seen over 45 days ago are pruned.
//
// Env: ADMIN_KEY gates manual writes, CRON_SECRET the scheduled one,
// INGEST_HANDLES / INGEST_SUBSTACKS configure the daily run.

import { supabase } from './_supabase.js';
import { runArticles } from './_articles.js';

const RSS = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const FETCH_TIMEOUT_MS = 9000;

async function get(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${res.status} from ${url.slice(0, 60)}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// A handle (@AlexHormozi) is not a channel id. The channel page carries its own
// RSS <link rel="alternate">, and that URL contains the canonical id.
//
// Deliberately NOT matching "channelId":"UC..." — that appears dozens of times
// on the page for recommended channels in the sidebar, and the first hit is
// somebody else's channel. The RSS link is the only occurrence that is
// guaranteed to be this page's own channel.
async function resolveChannelId(handle) {
  const clean = String(handle).trim().replace(/^@/, '');
  if (/^UC[A-Za-z0-9_-]{22}$/.test(clean)) return clean; // already an id

  const html = await get(`https://www.youtube.com/@${encodeURIComponent(clean)}`);
  const m = html.match(/channel_id=(UC[A-Za-z0-9_-]{22})/);
  if (!m) throw new Error(`Could not resolve @${clean} — channel page had no RSS link`);
  return m[1];
}

// The feed is small, well-formed and fixed-shape, so a regex pass beats adding
// an XML parser dependency to a serverless function.
function parseFeed(xml) {
  const author = (xml.match(/<author>\s*<name>(.*?)<\/name>/s) || [])[1] || 'Unknown';
  const entries = [];
  for (const block of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
    const pick = (re) => { const m = block.match(re); return m ? m[1] : null; };
    const views = Number(pick(/views="(\d+)"/) || 0);
    const videoId = pick(/<yt:videoId>(.*?)<\/yt:videoId>/);
    if (!videoId) continue;
    entries.push({
      videoId,
      title: decodeEntities(pick(/<title>([\s\S]*?)<\/title>/) || ''),
      published: pick(/<published>(.*?)<\/published>/),
      views,
      ratings: Number(pick(/count="(\d+)"/) || 0),
    });
  }
  return { author: decodeEntities(author), entries };
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function median(nums) {
  const s = nums.filter((n) => n > 0).sort((a, b) => a - b);
  if (!s.length) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function compact(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(n);
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
}

// Channel → the Discover category it belongs in. Unknown channels default to
// creators rather than being dropped, so a new handle still ingests.
function categorise(author) {
  const a = author.toLowerCase();
  if (/hormozi|founder|startup|saas|business|entrepreneur/.test(a)) return 'founders';
  if (/write|author|essay|book|word/.test(a)) return 'writers';
  return 'creators';
}

async function collect(handle, minMultiple) {
  const channelId = await resolveChannelId(handle);
  const { author, entries } = parseFeed(await get(RSS + channelId));
  if (!entries.length) return { handle, channelId, author, baseline: 0, rows: [], considered: 0 };

  const baseline = median(entries.map((e) => e.views));
  const bare = String(handle).trim().replace(/^@/, '');

  const rows = entries
    .map((e) => ({ ...e, multiple: baseline ? e.views / baseline : 0 }))
    .filter((e) => e.multiple >= minMultiple && e.views > 0)
    .sort((a, b) => b.multiple - a.multiple)
    .map((e, idx) => ({
      id: `yt_${slug(bare)}_${e.videoId}`,
      cat: categorise(author),
      creator_name: author,
      handle: `@${bare} · YouTube`,
      avatar_handle: bare,
      text: e.title,
      outlier_tag: `${e.multiple.toFixed(1)}× outlier`,
      views: `${compact(e.views)} views`,
      source_url: `https://www.youtube.com/watch?v=${e.videoId}`,
      media_type: 'video',
      thumb_url: `https://i.ytimg.com/vi/${e.videoId}/hqdefault.jpg`,
      duration: null,        // not in the RSS feed; left null rather than faked
      likes: e.ratings ? compact(e.ratings) : null,
      reposts: null,
      position: idx,
    }));

  return { handle, channelId, author, baseline, considered: entries.length, rows };
}

// Substack: same question as YouTube, different metric. Reactions stand in for
// views because they are what the archive exposes, and a post is an outlier
// when it beat its own publication's median.
async function collectSubstack(pub, minMultiple) {
  const name = String(pub).trim().replace(/^@/, '').replace(/\.substack\.com$/, '');
  const url = `https://${encodeURIComponent(name)}.substack.com/api/v1/archive?sort=new&limit=24`;
  // The archive used to be a bare array; it is now { posts, nextCursor }.
  // Accept both, so the next format change fails loudly rather than silently.
  const data = JSON.parse(await get(url));
  const posts = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : null);
  if (!posts) throw new Error(`Unexpected archive format from ${name}`);
  if (!posts.length) {
    return { handle: '@' + name, author: name, baseline: 0, considered: 0, rows: [] };
  }

  const byline = (posts[0].publishedBylines || [])[0] || {};
  // Substack's own publication posts without a personal byline.
  const author = byline.name || (name === 'on' ? 'On Substack' : name);
  const baseline = median(posts.map((p) => p.reaction_count || 0));

  const rows = posts
    .map((p) => ({ p, multiple: baseline ? (p.reaction_count || 0) / baseline : 0 }))
    .filter(({ p, multiple }) => multiple >= minMultiple && (p.reaction_count || 0) > 0)
    .sort((a, b) => b.multiple - a.multiple)
    .map(({ p, multiple }, idx) => ({
      id: `sub_${slug(name)}_${slug(p.slug || String(p.id))}`,
      cat: 'writers',                       // Substack is the writers source
      creator_name: author,
      handle: `@${name} · Substack`,
      avatar_handle: byline.handle || name,
      // Subtitle carries the actual argument more often than the title does.
      text: p.subtitle ? `${p.title} — ${p.subtitle}` : p.title,
      outlier_tag: `${multiple.toFixed(1)}× outlier`,
      views: `${compact(p.reaction_count || 0)} reactions`,
      source_url: p.canonical_url || `https://${name}.substack.com/p/${p.slug}`,
      media_type: p.cover_image ? 'image' : null,
      thumb_url: p.cover_image || null,
      duration: null,
      likes: compact(p.reaction_count || 0),
      reposts: p.restacks ? compact(p.restacks) : null,
      position: idx,
    }));

  return { handle: '@' + name, author, baseline, considered: posts.length, rows };
}

export default async function handler(req, res) {
  // Articles feed (/api/ingest-articles → ?job=articles). Its own slice of
  // work, run from several daily crons; see api/_articles.js.
  if ((req.query && req.query.job) === 'articles') return articlesJob(req, res);

  // Eight channels publish a few videos a day between them, and a video only
  // becomes an outlier once it beats its channel's median — which takes days.
  // Genuine daily turnover is a function of how many creators are watched, so
  // the default list is wide rather than tidy.
  // Every handle here was checked to resolve; four candidates (@ThePeterAttiaDrive,
  // @AliAbdaalPodcast, @TheColinandSamirShow, @nathanielldrew) 404 on YouTube and
  // were dropped rather than shipped as silent failures in the daily run.
  const DEFAULT_HANDLES = [
    'AlexHormozi', 'ChrisWillx', 'gregisenberg', 'aliabdaal', 'MyFirstMillionPod',
    'ycombinator', 'ThomasFrank', 'ImanGadzhi', 'lexfridman', 'GaryVee',
    'noahkagan', 'NathanBarry', 'FinancialTimes', 'MattDAvella', 'StartupIdeasPod',
  ].join(',');
  const raw =
    req.query.handles ||
    (req.body && req.body.handles) ||
    // A cron request has no query string; INGEST_HANDLES is how the daily run
    // is configured without redeploying.
    process.env.INGEST_HANDLES ||
    DEFAULT_HANDLES;
  const handles = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((h) => String(h).trim()).filter(Boolean).slice(0, 40);

  // Substack fills the writers category, which YouTube barely touches — its
  // channels categorise almost entirely as creators.
  // Verified to return a real archive with reaction counts. Dropped:
  // lennysnewsletter and thebrowser (no archive JSON), every / stratechery /
  // creatorscience (1-2 posts, so the median is the post itself and every
  // multiple comes out 1.0x — a baseline of one is not a baseline).
  // Rechecked 2 Dec 2026: each returns 24 recent posts with reaction counts.
  // Weighted towards writers who teach newsletter growth, since Sona's readers
  // are mostly Substack writers.
  const DEFAULT_SUBSTACKS = [
    'on', 'thedankoe', 'oneusefulthing', 'noahpinion', 'kyla', 'platformer',
    'astralcodexten', 'thegeneralist', 'notboring', 'garbageday', 'slowboring',
    'writebuildscale', 'natalieoneill', 'pubstacksuccess', 'mattgiaro',
    'wanderwealth', 'taylinsimmonds', 'buildtolaunch', 'sahilbloom',
  ].join(',');
  const rawSubs =
    req.query.substacks ||
    (req.body && req.body.substacks) ||
    process.env.INGEST_SUBSTACKS ||
    DEFAULT_SUBSTACKS;
  const substacks = (Array.isArray(rawSubs) ? rawSubs : String(rawSubs).split(','))
    .map((h) => String(h).trim()).filter(Boolean).slice(0, 30);

  if (!handles.length) {
    return res.status(400).json({
      error: 'Pass ?handles=@name,@name (or set INGEST_HANDLES)',
    });
  }

  const minMultiple = Number(
    req.query.minMultiple || (req.body && req.body.minMultiple) || 1.8
  );

  // Channels are fetched in parallel batches, not one after another. Sequential
  // took 4.8s for eight handles, and Vercel caps a function at 10s — so the old
  // loop hit the ceiling at roughly sixteen channels. Since "something new every
  // day" is a function of how many creators are watched, that ceiling was the
  // real constraint on the feature, not the ingest logic.
  //
  // Batched rather than one big Promise.all: forty simultaneous requests to
  // YouTube is a good way to start getting rate-limited or blocked.
  const CONCURRENCY = 8;
  const results = [];
  const failed = [];

  // One queue for both sources so the batching and the 10s budget are shared.
  const jobs = [
    ...handles.map((h) => ({ label: h, run: () => collect(h, minMultiple) })),
    ...substacks.map((p) => ({ label: p + ' (substack)', run: () => collectSubstack(p, minMultiple) })),
  ];
  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    const batch = jobs.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((j) => j.run()));
    settled.forEach((r, idx) => {
      // One dead source must not lose the rest of the batch.
      if (r.status === 'fulfilled') results.push(r.value);
      else failed.push({ handle: batch[idx].label, error: r.reason.message });
    });
  }

  const rows = results.flatMap((r) => r.rows);

  // Vercel Cron invokes with GET and an Authorization bearer, not a POST with
  // the admin key, so the daily run is authorised on that instead. Everything
  // else about a cron run is a normal write.
  const cronSecret = process.env.CRON_SECRET;
  const isCron = Boolean(
    cronSecret && req.headers.authorization === `Bearer ${cronSecret}`
  );

  // Vercel labels its own invocations with this user agent and header. They are
  // detection only — the bearer above stays the security boundary, since either
  // can be forged by anyone. Knowing a request was MEANT to be the daily run is
  // what lets an unauthorised one fail loudly instead of quietly previewing.
  const looksLikeCron = Boolean(
    req.headers['x-vercel-cron-schedule'] ||
    /^vercel-cron\//.test(String(req.headers['user-agent'] || ''))
  );

  // A scheduled run that cannot authorise used to fall straight through to the
  // preview below and answer 200, so an unset CRON_SECRET looked like a healthy
  // daily job while nothing was ever written — the feed went stale and the
  // database sat idle long enough to be scheduled for pausing. Refuse instead,
  // so the cron goes red and says why.
  if (looksLikeCron && !isCron) {
    const reason = cronSecret
      ? 'CRON_SECRET is set but the Authorization header did not match it'
      : 'CRON_SECRET is not set, so Vercel sends no Authorization header to compare';
    console.error(`[Ingest] Scheduled run refused: ${reason}. Nothing was written.`);
    return res.status(500).json({ error: 'Scheduled run not authorised', reason, written: 0 });
  }

  // GET previews. Nothing is written until an authenticated POST — or a cron.
  if (req.method !== 'POST' && !isCron) {
    return res.status(200).json({
      preview: true,
      minMultiple,
      channels: results.map(({ rows: r, ...rest }) => ({ ...rest, wouldWrite: r.length })),
      failed,
      rows,
    });
  }

  if (!isCron) {
    const adminKey = process.env.ADMIN_KEY;
    if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }
  if (!supabase) return res.status(503).json({ error: 'Database not configured' });
  if (!rows.length) {
    // Touch the database even on an empty day. A scheduled run that returns
    // without querying leaves a free Supabase project looking idle, and idle
    // projects get paused.
    const { count } = await supabase.from('outliers').select('id', { count: 'exact', head: true });
    return res.status(200).json({
      written: 0, note: 'Nothing cleared the threshold', outliers: count ?? null, failed,
    });
  }

  // Replace mode deletes only this endpoint's own rows (id prefix yt_), so a
  // curated hand-picked feed is never wiped by an ingest run.
  const mode = (req.query.mode || (req.body && req.body.mode) || 'append').toLowerCase();
  if (mode === 'replace') {
    const { error } = await supabase.from('outliers').delete().or('id.like.yt\\_%,id.like.sub\\_%');
    if (error) return res.status(500).json({ error: 'Clear failed: ' + error.message });
  }

  const { error } = await supabase.from('outliers').upsert(rows, { onConflict: 'id' });
  if (error) return res.status(500).json({ error: 'Write failed: ' + error.message });

  // Keep the feed fresh and the table small: drop ingested posts first seen
  // over 45 days ago, unless today's run still found them (a post still in a
  // source's recent list would otherwise come back next day marked as new).
  // Hand-curated rows have other id prefixes and are never touched.
  let pruned = 0;
  try {
    const cutoff = new Date(Date.now() - 45 * 864e5).toISOString();
    const keep = new Set(rows.map((r) => r.id));
    const { data: old } = await supabase.from('outliers').select('id')
      .lt('captured_at', cutoff).or('id.like.yt\\_%,id.like.sub\\_%').limit(500);
    const stale = (old || []).map((r) => r.id).filter((id) => !keep.has(id));
    if (stale.length) {
      const { error: delErr } = await supabase.from('outliers').delete().in('id', stale);
      if (!delErr) pruned = stale.length;
    }
  } catch (e) {
    console.warn('[Ingest] prune skipped:', e.message);
  }

  return res.status(200).json({ written: rows.length, pruned, mode, minMultiple, failed });
}

// Same authorisation as the main run: a Vercel Cron bearer, or a POST with the
// admin key. Anything else is refused, since this job only writes.
async function articlesJob(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  const isCron = Boolean(cronSecret && req.headers.authorization === `Bearer ${cronSecret}`);
  const adminKey = process.env.ADMIN_KEY;
  const isAdmin = Boolean(req.method === 'POST' && adminKey && req.headers['x-admin-key'] === adminKey);
  if (!isCron && !isAdmin) {
    const looksLikeCron = Boolean(req.headers['x-vercel-cron-schedule'] || /^vercel-cron\//.test(String(req.headers['user-agent'] || '')));
    return res.status(looksLikeCron ? 500 : 401).json({ error: looksLikeCron ? 'Scheduled run not authorised (check CRON_SECRET)' : 'Unauthorized' });
  }
  if (!supabase) return res.status(503).json({ error: 'Database not configured' });
  try {
    const stats = await runArticles({ supabase });
    return res.status(200).json(stats);
  } catch (e) {
    // Most likely cause on a first deploy: migration-articles.sql not run yet.
    console.error('[Ingest articles]', e.message);
    return res.status(500).json({ error: e.message, hint: 'Has migration-articles.sql been run in Supabase?' });
  }
}
