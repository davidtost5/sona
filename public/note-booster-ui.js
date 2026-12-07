/* "Make it viral" view in /app. Everything here runs on the device:
 * scoring and rewriting come from note-booster.js, no model, no network.
 */
(function () {
  'use strict';
  var B = window.SonaBoost;
  var form = document.getElementById('nb-form');
  if (!B || !form) return;

  var ta = document.getElementById('nb-text');
  var titleEl = document.getElementById('nb-title');
  var subEl = document.getElementById('nb-subtitle');
  var fields = document.querySelector('.nb-article-fields');
  var read = document.getElementById('nb-read');
  var note = document.getElementById('nb-note');
  var count = document.getElementById('nb-count');
  var reformatBtn = document.getElementById('nb-reformat');
  var out = document.getElementById('nb-variants');
  var mode = 'note';

  var GOAL_LABEL = { likes: 'Likes', restacks: 'Restacks', comments: 'Comments', subscribers: 'Subscribers' };

  function esc(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function track(event, props) {
    try { if (window.posthog && window.posthog.capture) window.posthog.capture(event, props || {}); } catch (e) { /* optional */ }
  }
  function playbook() {
    try { return (window.sonaPlaybook && window.sonaPlaybook()) || {}; } catch (e) { return {}; }
  }
  function bar(p) { return '<i class="ir-bar"><u style="width:' + Math.max(0, Math.min(100, p)) + '%"></u></i>'; }
  function checksHtml(checks) {
    var failing = checks.filter(function (c) { return !c.pass; }).sort(function (a, b) { return b.weight - a.weight; });
    var passing = checks.filter(function (c) { return c.pass; });
    return (failing.length ? '<div class="ir-sub">Fix these first</div>' + failing.map(function (c) {
        return '<div class="nb-check no"><i>●</i><div>' + esc(c.label) + '<p>' + esc(c.tip) + '</p></div></div>';
      }).join('') : '<div class="ir-sub">Every check passes.</div>') +
      (passing.length ? '<div class="ir-sub">Already working</div>' + passing.map(function (c) {
        return '<div class="nb-check ok"><i>✓</i><div>' + esc(c.label) + '</div></div>';
      }).join('') : '');
  }
  function gradeHtml(r) {
    return '<div class="nb-grade" style="--p:' + r.score + '" title="' + r.score + ' / 100"><b>' + esc(r.grade) + '</b></div>';
  }

  function setMode(m) {
    mode = m;
    document.querySelectorAll('[data-nbmode]').forEach(function (b) { b.classList.toggle('active', b.dataset.nbmode === m); });
    fields.hidden = m !== 'article';
    ta.placeholder = m === 'article' ? 'Paste the opening of the article (the first few paragraphs are enough)…' : 'Paste the note here…';
    reformatBtn.hidden = m === 'article';
    document.getElementById('nb-go').textContent = m === 'article' ? 'Give me titles' : 'Rewrite it';
    out.hidden = true;
    setNote('');
    render();
  }
  document.querySelectorAll('[data-nbmode]').forEach(function (b) {
    b.addEventListener('click', function () { setMode(b.dataset.nbmode); });
  });

  function renderNote() {
    var text = ta.value;
    var r = B.score(text);
    read.innerHTML =
      '<div class="ir-head"><b>Note score</b><span>computed on your device · free</span></div>' +
      '<div class="nb-top">' + gradeHtml(r) +
        '<div class="nb-goals">' + Object.keys(GOAL_LABEL).map(function (g) {
          return '<div class="nb-goal"><span>' + GOAL_LABEL[g] + '</span>' + bar(r.goals[g]) + '<span class="ir-pct">' + r.goals[g] + '%</span></div>';
        }).join('') + '</div>' +
      '</div>' + checksHtml(r.checks) +
      '<div class="ir-sub">Close with an easy question (drives comments)</div>' +
      '<div class="nb-endings">' + B.endings(text).map(function (q) {
        return '<button type="button" class="ir-use nb-ending" data-q="' + esc(q) + '">' + esc(q) + '</button>';
      }).join('') + '</div>' +
      '<p class="ir-foot">A checklist from what top Substack notes share, not a prediction. Real breakouts are rare, so post often and keep the ones that land.</p>';
  }

  function renderArticle() {
    var r = B.scoreArticle({ title: titleEl.value, subtitle: subEl.value, body: ta.value });
    read.innerHTML =
      '<div class="ir-head"><b>Article score</b><span>title, subtitle and opening · free</span></div>' +
      '<div class="nb-top">' + gradeHtml(r) +
        '<p class="dec-sub" style="margin:0">The title, subtitle and first sentence decide whether anyone opens it. This checks them against Substack posts that beat their author\'s average 3 to 140 times this quarter.</p>' +
      '</div>' + checksHtml(r.checks);
  }

  function render() {
    var n = ta.value.trim().length;
    count.textContent = n + ' characters';
    count.classList.toggle('over', mode === 'note' && n > 400);
    var empty = mode === 'note' ? n < 10 : (titleEl.value.trim().length < 3 && n < 10);
    if (empty) { read.hidden = true; return; }
    read.hidden = false;
    if (mode === 'note') renderNote(); else renderArticle();
  }

  var timer = null;
  [ta, titleEl, subEl].forEach(function (el) {
    el.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(render, 120); });
  });

  reformatBtn.addEventListener('click', function () {
    if (!ta.value.trim()) return;
    ta.value = B.reformat(ta.value);
    render();
    track('note_reformatted');
  });

  read.addEventListener('click', function (e) {
    var b = e.target.closest('.nb-ending');
    if (!b) return;
    ta.value = ta.value.replace(/\s+$/, '') + '\n\n' + b.dataset.q;
    render();
    track('note_ending_added');
  });

  function setNote(msg, isErr) {
    note.innerHTML = msg;
    note.classList.toggle('err', Boolean(isErr));
  }

  function actions() {
    return '<div class="nb-var-actions">' +
      '<button type="button" class="ir-use" data-act="copy">Copy</button>' +
      '<button type="button" class="ir-use" data-act="edit">Edit here</button>' +
      '<button type="button" class="ir-use" data-act="draft">Send to Drafts</button></div>';
  }

  function renderVariants(variants, frames, framesLabel) {
    out.hidden = false;
    var items = [];
    var html = '';
    if (variants.length) {
      html += '<div class="ir-sub" style="margin-top:22px">Rewrites · built from your own lines, fill any [brackets]</div>';
      html += variants.map(function (v) {
        var i = items.push(v) - 1;
        return '<div class="nb-var" data-i="' + i + '">' +
          '<div class="nb-var-top"><span class="nb-var-goal">' + esc(GOAL_LABEL[v.goal] || v.goal) + '</span>' +
          '<span class="ir-cat">' + esc(v.move) + '</span>' +
          '<span class="nb-var-score">' + esc(B.score(v.text).grade) + ' · ' + v.score + '/100</span></div>' +
          '<pre>' + esc(v.text) + '</pre>' +
          (v.banned && v.banned.length ? '<p class="nb-why">Uses ' + v.banned.map(function (b) { return '“' + esc(b) + '”'; }).join(', ') + ' from your never-say list.</p>' : '') +
          actions() + '</div>';
      }).join('');
    }
    if (frames.length) {
      html += '<div class="ir-sub" style="margin-top:22px">' + esc(framesLabel) + '</div><div class="nb-frames">' +
        frames.map(function (f) {
          var i = items.push({ goal: 'hook', move: f.move, text: f.frame }) - 1;
          return '<div class="nb-var" data-i="' + i + '"><div class="nb-var-top"><span class="ir-cat">' + esc(f.move) + '</span></div>' +
            '<pre class="nb-frame">' + esc(f.frame) + '</pre>' + actions() + '</div>';
        }).join('') + '</div>';
    }
    out.innerHTML = html;
    out._list = items;
  }

  out.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var card = b.closest('.nb-var');
    var v = out._list && out._list[Number(card.dataset.i)];
    if (!v) return;
    if (b.dataset.act === 'copy') {
      if (navigator.clipboard) navigator.clipboard.writeText(v.text);
      b.textContent = 'Copied';
      setTimeout(function () { b.textContent = 'Copy'; }, 1400);
      track('boost_variant_copied', { goal: v.goal, mode: mode });
    } else if (b.dataset.act === 'edit') {
      if (mode === 'article' && v.goal === 'hook') titleEl.value = v.text; else ta.value = v.text;
      render();
      (mode === 'article' && v.goal === 'hook' ? titleEl : ta).focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (b.dataset.act === 'draft') {
      if (typeof window.switchView === 'function') window.switchView('studio');
      var title = document.getElementById('draft-title');
      var body = document.getElementById('draft-body');
      var plat = document.getElementById('draft-platform');
      if (title && !title.value) title.value = mode === 'article' ? (titleEl.value || 'Substack article') : 'Substack note (' + (GOAL_LABEL[v.goal] || v.move).toLowerCase() + ')';
      if (plat) { for (var k = 0; k < plat.options.length; k++) { if (/substack/i.test(plat.options[k].value)) { plat.selectedIndex = k; break; } } }
      if (body) {
        body.value = v.text + (body.value ? '\n\n' + body.value : '');
        body.dispatchEvent(new Event('input'));
        body.focus();
      }
      track('boost_variant_drafted', { goal: v.goal, mode: mode });
    }
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var pb = playbook();
    if (mode === 'note') {
      var text = ta.value.trim();
      if (text.length < 20) { setNote('Paste a note first (at least a sentence).', true); return; }
      var before = B.score(text).score;
      var variants = B.rewrite(text, { playbook: pb });
      var best = variants.reduce(function (m, v) { return Math.max(m, v.score); }, 0);
      setNote(best > before ? 'Your note scores ' + before + '. The best rewrite scores ' + best + '. Same words, sharper order.' : 'Your note already scores ' + before + '. Here are versions aimed at each goal.');
      renderVariants(variants, B.hookOptions(text, { playbook: pb }), 'Other hooks to try · frames from notes that beat their author\'s average 4 to 8 times');
      track('note_rewritten', { before: before, best: best });
    } else {
      var all = titleEl.value + ' ' + subEl.value + ' ' + ta.value;
      if (all.trim().length < 10) { setNote('Add a title or paste the opening first.', true); return; }
      setNote('Title frames from Substack posts that beat their author\'s average this quarter, filled with your topic. Fill the brackets with your real numbers.');
      renderVariants([], B.scoreArticle({ title: titleEl.value, subtitle: subEl.value, body: ta.value }).titles, 'Titles to try');
      track('article_titles_generated');
    }
    out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
})();
