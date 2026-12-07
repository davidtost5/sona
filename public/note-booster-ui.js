/* Note Booster view in /app. Scoring is local (note-booster.js); the
 * "Write viral variants" button calls /api/boost, which uses Claude.
 */
(function () {
  'use strict';
  var B = window.SonaBoost;
  var form = document.getElementById('nb-form');
  if (!B || !form) return;

  var ta = document.getElementById('nb-text');
  var read = document.getElementById('nb-read');
  var note = document.getElementById('nb-note');
  var count = document.getElementById('nb-count');
  var go = document.getElementById('nb-go');
  var out = document.getElementById('nb-variants');

  var GOAL_LABEL = { likes: 'Likes', restacks: 'Restacks', comments: 'Comments', subscribers: 'Subscribers' };

  function esc(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function track(event, props) {
    try { if (window.posthog && window.posthog.capture) window.posthog.capture(event, props || {}); } catch (e) { /* analytics is optional */ }
  }
  function bar(p) { return '<i class="ir-bar"><u style="width:' + Math.max(0, Math.min(100, p)) + '%"></u></i>'; }

  function renderScore() {
    var text = ta.value;
    var n = text.trim().length;
    count.textContent = n + ' characters';
    count.classList.toggle('over', n > 400);
    if (n < 10) { read.hidden = true; return; }
    var r = B.score(text);
    var failing = r.checks.filter(function (c) { return !c.pass; }).sort(function (a, b) { return b.weight - a.weight; });
    var passing = r.checks.filter(function (c) { return c.pass; });
    read.hidden = false;
    read.innerHTML =
      '<div class="ir-head"><b>Note score</b><span>computed on your device · free</span></div>' +
      '<div class="nb-top">' +
        '<div class="nb-grade" style="--p:' + r.score + '" title="' + r.score + ' / 100"><b>' + esc(r.grade) + '</b></div>' +
        '<div class="nb-goals">' + Object.keys(GOAL_LABEL).map(function (g) {
          return '<div class="nb-goal"><span>' + GOAL_LABEL[g] + '</span>' + bar(r.goals[g]) + '<span class="ir-pct">' + r.goals[g] + '%</span></div>';
        }).join('') + '</div>' +
      '</div>' +
      (failing.length ? '<div class="ir-sub">Fix these first</div>' + failing.map(function (c) {
        return '<div class="nb-check no"><i>●</i><div>' + esc(c.label) + '<p>' + esc(c.tip) + '</p></div></div>';
      }).join('') : '<div class="ir-sub">Every check passes. Post it, or write variants to test a different angle.</div>') +
      (passing.length ? '<div class="ir-sub">Already working</div>' + passing.map(function (c) {
        return '<div class="nb-check ok"><i>✓</i><div>' + esc(c.label) + '</div></div>';
      }).join('') : '') +
      '<div class="ir-sub">Close with an easy question (drives comments)</div>' +
      '<div class="nb-endings">' + B.endings(text).map(function (q) {
        return '<button type="button" class="ir-use nb-ending" data-q="' + esc(q) + '">' + esc(q) + '</button>';
      }).join('') + '</div>' +
      '<p class="ir-foot">A checklist from what top Substack notes share, not a prediction. Real breakouts are rare, so post often and keep the ones that land.</p>';
  }

  var timer = null;
  ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(renderScore, 120); });

  document.getElementById('nb-reformat').addEventListener('click', function () {
    if (!ta.value.trim()) return;
    ta.value = B.reformat(ta.value);
    renderScore();
    track('note_reformatted');
  });

  read.addEventListener('click', function (e) {
    var b = e.target.closest('.nb-ending');
    if (!b) return;
    ta.value = ta.value.replace(/\s+$/, '') + '\n\n' + b.dataset.q;
    renderScore();
    track('note_ending_added');
  });

  async function token() {
    try {
      if (window.Clerk && window.Clerk.session) return await window.Clerk.session.getToken();
    } catch (e) { /* fall through */ }
    return null;
  }

  function setNote(msg, isErr) {
    note.innerHTML = msg;
    note.classList.toggle('err', Boolean(isErr));
  }

  function renderVariants(list) {
    out.hidden = false;
    out.innerHTML = '<div class="ir-sub" style="margin-top:22px">Variants · edit before posting, keep your voice</div>' +
      list.map(function (v, i) {
        var s = B.score(v.text);
        return '<div class="nb-var" data-i="' + i + '">' +
          '<div class="nb-var-top"><span class="nb-var-goal">' + esc(GOAL_LABEL[v.goal] || v.goal || 'Variant') + '</span>' +
          (v.hook_type ? '<span class="ir-cat">' + esc(v.hook_type) + '</span>' : '') +
          '<span class="nb-var-score">' + s.grade + ' · ' + s.score + '/100</span></div>' +
          '<pre>' + esc(v.text) + '</pre>' +
          (v.why ? '<p class="nb-why">' + esc(v.why) + '</p>' : '') +
          '<div class="nb-var-actions">' +
            '<button type="button" class="ir-use" data-act="copy">Copy</button>' +
            '<button type="button" class="ir-use" data-act="edit">Edit here</button>' +
            '<button type="button" class="ir-use" data-act="draft">Send to Drafts</button>' +
          '</div></div>';
      }).join('');
    out._list = list;
  }

  out.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var card = b.closest('.nb-var');
    var v = out._list && out._list[Number(card.dataset.i)];
    if (!v) return;
    if (b.dataset.act === 'copy') {
      navigator.clipboard && navigator.clipboard.writeText(v.text);
      b.textContent = 'Copied';
      setTimeout(function () { b.textContent = 'Copy'; }, 1400);
      track('note_variant_copied', { goal: v.goal });
    } else if (b.dataset.act === 'edit') {
      ta.value = v.text;
      renderScore();
      ta.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (b.dataset.act === 'draft') {
      if (typeof window.switchView === 'function') window.switchView('studio');
      var title = document.getElementById('draft-title');
      var body = document.getElementById('draft-body');
      var plat = document.getElementById('draft-platform');
      if (title && !title.value) title.value = 'Substack note (' + (GOAL_LABEL[v.goal] || 'variant').toLowerCase() + ')';
      if (plat) { for (var k = 0; k < plat.options.length; k++) { if (/substack/i.test(plat.options[k].value)) { plat.selectedIndex = k; break; } } }
      if (body) {
        body.value = v.text + (body.value ? '\n\n' + body.value : '');
        body.dispatchEvent(new Event('input'));
        body.focus();
      }
      track('note_variant_drafted', { goal: v.goal });
    }
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var text = ta.value.trim();
    if (text.length < 20) { setNote('Paste a note first (at least a sentence).', true); return; }
    go.disabled = true;
    var label = go.textContent;
    go.textContent = 'Writing variants…';
    setNote('Reading why it works and writing stronger versions. About 10 seconds.');
    track('note_boost_requested', { chars: text.length, score: B.score(text).score });
    try {
      var t = await token();
      var r = await fetch('/api/boost', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, t ? { Authorization: 'Bearer ' + t } : {}),
        body: JSON.stringify({ text: text }),
      });
      var j = {};
      try { j = await r.json(); } catch (_) { /* non-JSON error page */ }
      if (r.status === 401) { setNote('Sign in to write variants. The score above stays free.', true); return; }
      if (r.status === 402) {
        setNote('AI variants are part of the Creator plan. The score and fixes above stay free. <a href="#" id="nb-upgrade">Upgrade</a>', true);
        var up = document.getElementById('nb-upgrade');
        if (up) up.addEventListener('click', function (ev) { ev.preventDefault(); if (window.claimSeat) window.claimSeat(go); });
        track('note_boost_paywalled');
        return;
      }
      if (r.status === 429) { setNote(esc(j.error || 'Daily limit reached. Try again tomorrow.'), true); return; }
      if (!r.ok || !Array.isArray(j.variants)) { setNote(esc(j.error || 'Could not write variants right now. The score above still works.'), true); return; }
      setNote(j.analysis ? '<b>Why it works:</b> ' + esc(j.analysis) : '');
      renderVariants(j.variants);
      track('note_boost_succeeded', { variants: j.variants.length });
    } catch (err) {
      setNote('Network error. The score above still works offline.', true);
    } finally {
      go.disabled = false;
      go.textContent = label;
    }
  });
})();
