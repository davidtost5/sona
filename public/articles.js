/* Articles: Substack articles that beat their author's own average.
 *
 * Reads the public `articles` table (written several times a day by
 * /api/ingest-articles) straight from Supabase, so it needs no endpoint of its
 * own. Loaded after app.html's inline script and uses its globals: sb, user,
 * saved, demoMode, toggleSave, switchView, escapeHtml.
 *
 * Ranking is all local and rule-based. Likes and dislikes stay on this device
 * and tilt the order: a disliked article is hidden and its author sinks, a
 * liked one lifts its author and topics.
 */
(function () {
  'use strict';
  var DAY = 864e5;
  var TASTE_KEY = 'sona-article-taste';
  var LENS_KEY = 'sona-article-lens';

  var esc = function (t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  function read(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  function track(ev, props) { try { if (window.posthog && window.posthog.capture) window.posthog.capture(ev, props || {}); } catch (_) {} }
  function compact(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(n);
  }
  function age(iso) {
    var d = (Date.now() - Date.parse(iso)) / DAY;
    if (d < 1) return Math.max(1, Math.round(d * 24)) + 'h';
    if (d < 60) return Math.round(d) + 'd';
    if (d < 365) return Math.round(d / 30) + 'mo';
    return Math.round(d / 365) + 'y';
  }
  function safeUrl(u) { return /^https:\/\//.test(u || '') ? u : ''; }

  // ── Lenses ──
  var LENSES = [
    { id: 'breakouts', name: 'Breakouts', ic: 'jumps',
      note: 'From the last 30 days, at least 3× the author’s usual likes. Biggest jump first.',
      icon: '<path d="m3 17 6-6 4 4 8-8"/><path d="M14 7h7v7"/>' },
    { id: 'gems', name: 'Hidden gems', ic: 'mix',
      note: 'Small writers (usually under 40 likes a post) who just did 4× or more.',
      icon: '<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20M12 21 8 9l4-6 4 6z"/>' },
    { id: 'viral', name: 'Viral now', ic: 'radar',
      note: 'Published this week, ranked by likes per day.',
      icon: '<path d="M12 2c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>' },
    { id: 'greats', name: 'All-time greats', ic: 'reach',
      note: 'The most-liked breakouts Sona has found, any age.',
      icon: '<path d="m3 8 4 4 5-7 5 7 4-4-2 11H5z"/>' },
  ];

  // Topics are matched on the title, subtitle and excerpt, so they always
  // describe what is actually in the feed.
  var TOPICS = [
    { id: 'psychology', name: 'Psychology', re: /\b(psycholog\w*|brain|dopamine|nervous system|anxi\w*|emotion\w*|trauma|ego|subconscious|mental|mind(s|set)?|therap\w*|behavio\w*)\b/i },
    { id: 'productivity', name: 'Productivity', re: /\b(productiv\w*|focus\w*|procrastinat\w*|habits?|routines?|deep work|attention|distract\w*|discipline\w*|time|hours|systems?|motivat\w*)\b/i },
    { id: 'relationships', name: 'Relationships', re: /\b(relationships?|love|dating|marriage|partner|friends?(hip)?|lonel\w*|family|parent\w*|men|women)\b/i },
    { id: 'philosophy', name: 'Philosophy', re: /\b(philosoph\w*|stoic\w*|nietzsche|aristotle|seneca|marcus|meaning|purpose|myth|wisdom|kafka|dostoevsky|camus)\b/i },
    { id: 'writing', name: 'Writing', re: /\b(writ\w*|essays?|newsletters?|substack|readers?|articulat\w*|words|storytell\w*|read(ing)?)\b/i },
    { id: 'money', name: 'Money & work', re: /\b(money|rich|wealth\w*|income|business\w*|career\w*|jobs?|work|skills?|creator|entrepreneur\w*|startups?|sell\w*)\b/i },
    { id: 'health', name: 'Health', re: /\b(health\w*|sleep|fitness|exercis\w*|diet|nutrition|body|movement|longevity|medit\w*)\b/i },
    { id: 'tech', name: 'AI & tech', re: /\b(ai|a\.i\.|chatgpt|claude|tech\w*|software|internet|algorithm\w*|scroll\w*|phones?|social media)\b/i },
    { id: 'self', name: 'Self-improvement', re: /\b(self[- ]?improvement|better|confiden\w*|charism\w*|growth|grow|become|becoming|potential|life you want|change your life|exceptional|dangerously|level up|polymath|genius)\b/i },
  ];

  // A real snapshot (7 Dec 2026) for the preview: local dev, demo mode, or
  // before migration-articles.sql has been run. Never mixed with live rows.
  var SAMPLE = (function () {
    var A = { host: 'alexanderomance.substack.com', author_name: 'Alexander Romance', author_photo: 'https://substack-post-media.s3.amazonaws.com/public/images/db98db1c-c94f-4033-887f-e9be6f2afd8a_200x200.png', baseline: 74 };
    var N = { host: 'www.noorman.blog', author_name: 'Stijn Noorman', author_photo: 'https://substack-post-media.s3.amazonaws.com/public/images/06fba178-21dd-4ccf-946f-c77e897c16b7_667x667.png', baseline: 62.5 };
    var img = function (id) { return 'https://substack-post-media.s3.amazonaws.com/public/images/' + id; };
    var r = function (who, slug, title, sub, excerpt, date, likes, restacks, cover, paid) {
      return Object.assign({}, who, {
        id: 'sample/' + slug, title: title, subtitle: sub, excerpt: excerpt, published_at: date,
        likes: likes, restacks: restacks, multiple: Math.round(likes / who.baseline * 100) / 100,
        url: 'https://' + who.host + '/p/' + slug, cover_url: img(cover), paid: !!paid,
      });
    };
    return [
      r(A, 'how-to-articulate-your-thoughts-better', 'How to Articulate Your Thoughts Better Than 99% of People', 'Why articulation is so important, and a guide to improving it.', '“Your success in life will be determined largely by your ability to speak, your ability to write, and the quality of your ideas, in that order.” — Patrick Winston', '2026-11-25T18:02:03Z', 2469, 395, 'fdbf3a69-67cf-45af-bc8d-0028796f2087_1200x630.png'),
      r(N, 'how-to-force-your-brain-to-crave', 'How to Force Your Brain to Crave Doing Hard Things', 'Fix your motivation, enjoy your work, and 10x your productivity', '', '2026-11-14T12:36:15Z', 781, 79, '7fa30d2d-bfe6-4aa4-abb0-7b20110e8307_1200x630.jpeg'),
      r(N, 'please-start-writing-itll-change', 'Please Start Writing. It’ll Change Your Life', 'The best way to think clearer, learn faster, and get freedom', '', '2026-11-22T13:16:08Z', 993, 120, '83aee2ab-5b3f-42d2-8562-1972cd1495e8_1730x909.png'),
      r(N, 'please-stop-scrolling-itll-change', 'Please Stop Scrolling. It’ll Change Your Life', 'How to reclaim your time, attention, and energy', '', '2026-12-03T13:15:34Z', 151, 23, 'e3f991eb-956a-4a15-a134-de3f4ab800a6_1734x907.png'),
      r(A, '7-strange-habits-of-highly-intelligent', 'You’ve Been Lied to About Intelligence (Here’s How to Become Dangerous)', 'A guide to understanding intelligence and effortlessly finding clarity.', '“The first qualification in a general-in-chief is a cool head.” — Napoleon', '2026-12-02T18:01:15Z', 159, 24, '497654e9-1ff4-463b-9bef-faa4d8111f4c_1200x630.png'),
      r(A, 'excellence-is-a-polymaths-game', 'Excellence is a polymath’s game', '', 'Picture the world as a black box.', '2026-06-28T17:01:55Z', 2044, 356, 'afb2fc26-f479-4a40-8e1f-34c2a13a9845_1200x630.png', true),
      r(A, 'how-to-become-dangerously-good-at', 'How to Become Dangerously Good at Anything', 'On perception and the blueprint to “talent.”', '“Talent hits a target no one else can hit; genius hits a target no one else can see.”', '2026-08-02T17:00:19Z', 1162, 160, '8a38eea9-200d-43a5-9136-3e3dfd246108_1200x630.png', true),
      r(A, 'the-key-to-effortless-charisma', 'Give Me 11 Minutes And I’ll Make You Effortlessly Charismatic', 'On building charisma effectively.', '', '2026-08-27T17:01:57Z', 344, 55, 'c924848a-97ac-45e3-9c67-595cc12f54d1_1200x630.png'),
    ];
  })();

  var state = {
    items: [],
    sample: false,
    loaded: false,
    loading: null,
    lens: (function () { var l = read(LENS_KEY, ''); return LENSES.some(function (x) { return x.id === l; }) ? l : 'breakouts'; })(),
    topic: null,
    showHidden: false,
    taste: (function () { var t = read(TASTE_KEY, {}); return { up: t.up || [], down: t.down || [] }; })(),
  };
  var pctCache = null;

  function hay(a) { return [a.title, a.subtitle, a.excerpt].filter(Boolean).join(' '); }
  function topicsOf(a) {
    if (!a._topics) { var h = hay(a); a._topics = TOPICS.filter(function (t) { return t.re.test(h); }); }
    return a._topics;
  }
  function days(a) { return (Date.now() - Date.parse(a.published_at)) / DAY; }
  function mult(a) { return Number(a.multiple) || 0; }

  // Taste: authors you liked or disliked, and topics of what you liked.
  function tasteFactor(a) {
    var up = state.taste.up, down = state.taste.down, f = 1;
    var byId = function (id) { return state.items.filter(function (x) { return x.id === id; })[0]; };
    var likedAuthors = {}, dislikedAuthors = {}, likedTopics = {};
    up.forEach(function (id) { var x = byId(id); if (x) { likedAuthors[x.host] = 1; topicsOf(x).forEach(function (t) { likedTopics[t.id] = 1; }); } });
    down.forEach(function (id) { var x = byId(id); if (x) dislikedAuthors[x.host] = 1; });
    if (likedAuthors[a.host]) f *= 1.25;
    if (dislikedAuthors[a.host]) f *= 0.6;
    if (topicsOf(a).some(function (t) { return likedTopics[t.id]; })) f *= 1.15;
    return f;
  }

  function rank(list, lens) {
    var by = function (score) { return list.map(function (a) { return [a, score(a) * tasteFactor(a)]; }).sort(function (x, y) { return y[1] - x[1]; }).map(function (x) { return x[0]; }); };
    if (lens === 'breakouts') { list = list.filter(function (a) { return days(a) <= 30 && mult(a) >= 3; }); return by(mult); }
    if (lens === 'gems') { list = list.filter(function (a) { return Number(a.baseline) > 0 && Number(a.baseline) <= 40 && mult(a) >= 4 && days(a) <= 90; }); return by(mult); }
    if (lens === 'viral') { list = list.filter(function (a) { return days(a) <= 7 && (mult(a) >= 1.5 || a.likes >= 100); }); return by(function (a) { return a.likes / Math.max(0.5, days(a)); }); }
    list = list.filter(function (a) { return mult(a) >= 3; });
    return by(function (a) { return a.likes; });
  }

  // Shown only for the top decile, like Digest: every row is already a
  // breakout, so "Top 60%" would read as a criticism.
  function pct(a) {
    if (!pctCache) pctCache = state.items.map(mult).filter(Boolean).sort(function (x, y) { return y - x; });
    var m = mult(a);
    if (!m || pctCache.length < 5) return 0;
    var better = pctCache.filter(function (x) { return x > m; }).length;
    return Math.max(1, Math.ceil(((better + 1) / pctCache.length) * 100));
  }

  // ── Data ──
  async function load(force) {
    if (state.loading && !force) return state.loading;
    state.loading = (async function () {
      var rows = null;
      var db = typeof sb !== 'undefined' ? sb : null;
      if (db && !(typeof demoMode !== 'undefined' && demoMode)) {
        try {
          var since = new Date(Date.now() - 120 * DAY).toISOString();
          var cols = 'id,host,pub_name,author_name,author_photo,title,subtitle,excerpt,url,cover_url,published_at,likes,restacks,comments,baseline,multiple,paid,first_seen';
          var res = await Promise.all([
            db.from('articles').select(cols).gte('published_at', since).order('published_at', { ascending: false }).limit(800),
            db.from('articles').select(cols).gte('multiple', 3).order('likes', { ascending: false }).limit(150),
          ]);
          if (res[0].error) throw res[0].error;
          var seen = {};
          rows = res[0].data.concat(res[1].data || []).filter(function (r) { if (seen[r.id]) return false; seen[r.id] = 1; return true; });
        } catch (e) {
          console.warn('[articles] using the sample, live feed unavailable:', e && e.message);
          rows = null;
        }
      }
      state.sample = !rows || !rows.length;
      state.items = state.sample ? SAMPLE.slice() : rows;
      state.loaded = true;
      pctCache = null;
      var n = document.getElementById('articles-count');
      if (n) n.textContent = rank(state.items, 'breakouts').length || '';
      if (document.querySelector('.view[data-view="articles"].active')) render();
      if (typeof renderSaved === 'function') { try { renderSaved(); } catch (_) {} }
      return state.items;
    })();
    return state.loading;
  }

  // ── Render ──
  var I = {
    up: '<path d="M7 10v11H3V10zM7 10l4-8a3 3 0 0 1 3 3v4h6a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21H7"/>',
    down: '<path d="M17 14V3h4v11zM17 14l-4 8a3 3 0 0 1-3-3v-4H4a2 2 0 0 1-2-2.3l1.4-8A2 2 0 0 1 5.4 3H17"/>',
    zeno: '<path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
    boost: '<path d="M13 2 3 14h7l-1 8 10-12h-7z"/>',
    heart: '<path d="M20.8 6.6a5 5 0 0 0-7.1 0L12 8.3l-1.7-1.7a5 5 0 1 0-7.1 7.1l8.8 8.8 8.8-8.8a5 5 0 0 0 0-7.1z"/>',
    restack: '<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    bookmark: function (on) { return '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"' + (on ? ' fill="currentColor"' : '') + '/>'; },
  };
  function svg(p) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; }

  function card(a, opts) {
    opts = opts || {};
    var url = safeUrl(a.url);
    var id = esc(a.id);
    var m = mult(a);
    var tier = m >= 10 ? 'hi' : m >= 5 ? 'mid' : '';
    var p = pct(a);
    var isSaved = typeof saved !== 'undefined' && saved.has(a.id);
    var liked = state.taste.up.indexOf(a.id) > -1;
    var disliked = state.taste.down.indexOf(a.id) > -1;
    var cover = safeUrl(a.cover_url);
    var topic = topicsOf(a)[0];
    var fresh = a.first_seen && Date.now() - Date.parse(a.first_seen) < 2 * DAY;
    var photo = safeUrl(a.author_photo);
    var mDisp = m >= 100 ? Math.round(m) : m >= 10 ? Math.round(m) : Math.round(m * 10) / 10;
    return '<article class="ar-card' + (disliked ? ' is-down' : '') + '" data-id="' + id + '">' +
      (url ? '<a class="ar-cover" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">' : '<div class="ar-cover">') +
        (cover ? '<img src="' + esc(cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span class="ar-cover-fallback">' + esc((a.author_name || '?').slice(0, 1)) + '</span>') +
        (a.paid ? '<span class="ar-paid">Paid</span>' : '') +
        (fresh ? '<span class="ar-new">New</span>' : '') +
      (url ? '</a>' : '</div>') +
      '<div class="ar-body">' +
        '<h3 class="ar-title">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(a.title) + '</a>' : esc(a.title)) + '</h3>' +
        ((a.subtitle || a.excerpt) ? '<p class="ar-excerpt">' + esc(a.subtitle || a.excerpt) + '</p>' : '') +
        '<div class="ar-by">' +
          '<span class="ar-av"' + (photo ? ' style="background-image:url(\'' + esc(photo) + '\')"' : '') + '></span>' +
          '<span class="ar-who"><b>' + esc(a.author_name || a.host) + '</b><span>' + esc(a.host.replace(/^www\./, '')) + ' · ' + age(a.published_at) + '</span></span>' +
        '</div>' +
        '<div class="dc-stats ar-stats">' +
          (m ? '<span class="dc-mult ' + tier + '" title="' + esc(a.likes + ' likes, against a usual ' + Math.round(a.baseline || 0) + ' for this writer') + '"><b>' + mDisp + '×</b> their average</span>' : '') +
          (p && p <= 10 ? '<span class="dc-chip" title="Top ' + p + '% of the articles in this feed, by multiple">Top ' + p + '%</span>' : '') +
          (topic && !opts.noTopic ? '<button type="button" class="dc-chip topic" data-ar-topic="' + topic.id + '">' + esc(topic.name) + '</button>' : '') +
          '<span class="dc-nums"><span title="Likes">' + svg(I.heart) + compact(a.likes) + '</span>' + (a.restacks ? '<span title="Restacks">' + svg(I.restack) + compact(a.restacks) + '</span>' : '') + '</span>' +
        '</div>' +
      '</div>' +
      '<footer class="ar-actions">' +
        '<button type="button" class="ar-icon' + (liked ? ' on' : '') + '" data-ar="up" aria-pressed="' + liked + '" title="More like this" aria-label="More like this">' + svg(I.up) + '</button>' +
        '<button type="button" class="ar-icon' + (disliked ? ' on' : '') + '" data-ar="down" aria-pressed="' + disliked + '" title="Less like this" aria-label="Less like this">' + svg(I.down) + '</button>' +
        '<span class="ar-gap"></span>' +
        '<button type="button" class="ar-act" data-ar="zeno" title="Ask Zeno why this one broke out">' + svg(I.zeno) + 'Ask Zeno</button>' +
        '<button type="button" class="ar-act" data-ar="boost" title="Open Make it viral with this article as the model">' + svg(I.boost) + 'Boost</button>' +
        '<button type="button" class="ar-icon save' + (isSaved ? ' on' : '') + '" data-ar="save" aria-pressed="' + isSaved + '" title="' + (isSaved ? 'Saved' : 'Save') + '" aria-label="' + (isSaved ? 'Remove from saved' : 'Save') + '">' + svg(I.bookmark(isSaved)) + '</button>' +
      '</footer>' +
    '</article>';
  }

  function render() {
    var view = document.querySelector('.view[data-view="articles"]');
    if (!view) return;
    var lensEl = document.getElementById('ar-lenses');
    var topicEl = document.getElementById('ar-topics');
    var note = document.getElementById('ar-note');
    var grid = document.getElementById('ar-grid');
    if (!state.loaded) { grid.innerHTML = '<div class="digest-empty">Loading articles…</div>'; return; }

    var down = state.taste.down;
    var visible = state.items.filter(function (a) { return state.showHidden || down.indexOf(a.id) < 0; });
    var inTopic = function (list) { return state.topic ? list.filter(function (a) { return topicsOf(a).some(function (t) { return t.id === state.topic; }); }) : list; };

    lensEl.innerHTML = LENSES.map(function (l) {
      var n = rank(inTopic(visible), l.id).length;
      return '<button type="button" class="lb-btn" data-ar-lens="' + l.id + '" aria-pressed="' + (state.lens === l.id) + '" title="' + esc(l.note) + '"><span class="lb-ic ' + l.ic + '">' + svg(l.icon) + '</span>' + l.name + '<span class="lb-n">' + n + '</span></button>';
    }).join('');

    var ranked = rank(visible, state.lens);
    topicEl.innerHTML = TOPICS.map(function (t) { return { t: t, n: ranked.filter(function (a) { return topicsOf(a).indexOf(t) > -1; }).length }; })
      .filter(function (x) { return x.n > 0 || state.topic === x.t.id; })
      .sort(function (x, y) { return y.n - x.n; })
      .map(function (x) { return '<button type="button" class="lb-btn plain" data-ar-topic="' + x.t.id + '" aria-pressed="' + (state.topic === x.t.id) + '">' + x.t.name + '<span class="lb-n">' + x.n + '</span></button>'; }).join('');

    var items = inTopic(ranked);
    var lens = LENSES.filter(function (l) { return l.id === state.lens; })[0];
    var topicName = state.topic ? (TOPICS.filter(function (t) { return t.id === state.topic; })[0] || {}).name : '';
    var hiddenN = down.filter(function (id) { return state.items.some(function (a) { return a.id === id; }); }).length;
    note.innerHTML = '<b>' + items.length + ' article' + (items.length === 1 ? '' : 's') + (topicName ? ' about ' + esc(topicName.toLowerCase()) : '') + '.</b> ' + esc(lens.note) +
      (state.sample ? ' <b>Preview:</b> a snapshot of two writers, until the live feed has articles.' : '') +
      (state.topic ? '<button type="button" data-ar-clear>Clear topic</button>' : '') +
      (hiddenN && !state.showHidden ? '<button type="button" data-ar-showhidden>Show ' + hiddenN + ' hidden</button>' : '');

    if (!items.length) {
      grid.innerHTML = '<div class="digest-empty">' + (state.lens === 'viral' ? 'Nothing from this week has taken off yet. Try Breakouts.' : state.lens === 'gems' ? 'No small writer has broken out here yet. Try Breakouts.' : 'No articles match these filters.') + '</div>';
      return;
    }
    grid.innerHTML = items.slice(0, 120).map(function (a) { return card(a); }).join('');
  }

  function byId(id) { return state.items.filter(function (a) { return a.id === id; })[0]; }

  function setTaste(id, kind) {
    var t = state.taste, other = kind === 'up' ? 'down' : 'up';
    var on = t[kind].indexOf(id) > -1;
    t[kind] = t[kind].filter(function (x) { return x !== id; });
    t[other] = t[other].filter(function (x) { return x !== id; });
    if (!on) t[kind].unshift(id);
    t.up = t.up.slice(0, 300); t.down = t.down.slice(0, 300);
    write(TASTE_KEY, t);
    track(kind === 'up' ? 'article_liked' : 'article_disliked', { on: !on });
    render();
  }

  // Send to Zeno: the article goes in as a decode, which Zeno answers with
  // the hook, the turn and the line to reuse.
  function toZeno(a) {
    var input = document.getElementById('hx-input');
    var form = document.getElementById('hx-form');
    if (!input || !form) return;
    switchView('home');
    input.value = 'Decode this article that did ' + (Math.round(mult(a) * 10) / 10) + '× its author’s average:\n\n' +
      [a.title, a.subtitle, a.excerpt].filter(Boolean).join('\n');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true }));
    track('article_sent_to_zeno');
  }

  // Send to the booster ("Make it viral", article mode) with this article's
  // title and subtitle as the model. Falls back to a draft when the booster
  // is not in this build.
  function toBooster(a) {
    var form = document.getElementById('nb-form');
    if (form) {
      switchView('boost');
      var modeBtn = document.querySelector('[data-nbmode="article"]');
      if (modeBtn) modeBtn.click();
      var set = function (elId, v) { var el = document.getElementById(elId); if (el) { el.value = v || ''; el.dispatchEvent(new Event('input', { bubbles: true })); } };
      set('nb-title', a.title);
      set('nb-subtitle', a.subtitle || '');
      set('nb-text', a.excerpt || '');
      track('article_sent_to_booster', { target: 'booster' });
      return;
    }
    switchView('studio');
    var nw = document.getElementById('draft-new'); if (nw) nw.click();
    var t = document.getElementById('draft-title'), b = document.getElementById('draft-body');
    if (t) t.value = a.title;
    if (b) b.value = 'Model: “' + a.title + '” by ' + (a.author_name || a.host) + ' (' + (Math.round(mult(a) * 10) / 10) + '× their average, ' + compact(a.likes) + ' likes)\n' + (a.url || '') + '\n\nMy version:\n';
    track('article_sent_to_booster', { target: 'draft' });
  }

  async function toggleSaved(a, btn) {
    if (typeof toggleSave !== 'function' || typeof user === 'undefined' || !user) return;
    await toggleSave(a.id, btn);
    render();
  }

  function onClick(e) {
    var lensB = e.target.closest('[data-ar-lens]');
    if (lensB) { state.lens = lensB.dataset.arLens; write(LENS_KEY, state.lens); track('articles_lens', { lens: state.lens }); render(); return; }
    var topicB = e.target.closest('[data-ar-topic]');
    if (topicB) { var id = topicB.dataset.arTopic; state.topic = state.topic === id ? null : id; render(); return; }
    if (e.target.closest('[data-ar-clear]')) { state.topic = null; render(); return; }
    if (e.target.closest('[data-ar-showhidden]')) { state.showHidden = true; render(); return; }
    var act = e.target.closest('[data-ar]');
    if (!act) return;
    var cardEl = act.closest('.ar-card');
    var a = cardEl && byId(cardEl.dataset.id);
    if (!a) return;
    var k = act.dataset.ar;
    if (k === 'up' || k === 'down') setTaste(a.id, k);
    else if (k === 'zeno') toZeno(a);
    else if (k === 'boost') toBooster(a);
    else if (k === 'save') toggleSaved(a, act);
  }

  async function show() {
    if (!state.loaded) { render(); await load(); }
    render();
  }

  window.refreshArticles = async function () {
    var btn = document.getElementById('ar-refresh');
    var label = document.getElementById('ar-refresh-label');
    if (!btn || btn.getAttribute('aria-busy') === 'true') return;
    var before = {}; state.items.forEach(function (a) { before[a.id] = 1; });
    btn.setAttribute('aria-busy', 'true'); label.textContent = 'Checking…';
    try {
      await load(true);
      render();
      var added = state.items.filter(function (a) { return !before[a.id]; }).length;
      label.textContent = added && !state.sample ? added + ' new' : 'Up to date';
    } catch (_) { label.textContent = 'Try again'; }
    finally { btn.removeAttribute('aria-busy'); setTimeout(function () { label.textContent = 'Refresh'; }, 2600); }
  };

  // Saved view: the saved articles, as cards.
  function savedCards() {
    if (typeof saved === 'undefined') return '';
    return state.items.filter(function (a) { return saved.has(a.id); }).map(function (a) { return card(a, { noTopic: true }); }).join('');
  }
  function savedCount() {
    if (typeof saved === 'undefined') return 0;
    return state.items.filter(function (a) { return saved.has(a.id); }).length;
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('.view[data-view="articles"]') || e.target.closest('#saved-grid .ar-card')) onClick(e);
  });

  window.SonaArticles = {
    load: load, show: show, render: render, savedCards: savedCards, savedCount: savedCount,
    // For tests.
    _rank: rank, _topicsOf: topicsOf, _sample: SAMPLE, _state: state,
  };

  // app.html calls load() once sign-in has settled. If this page was opened
  // directly (/app#articles) before that, show what we have now.
  // Also load now, in case sign-in settled before this script ran.
  if (document.querySelector('.view[data-view="articles"].active')) show(); else load();
})();
