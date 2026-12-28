/* Free tools for Substack writers: a name generator, an earnings calculator
 * and an image size checker. Everything runs in the browser: no API, no AI,
 * nothing typed or dropped here is sent anywhere.
 *
 * The functions are pure and tested in test/substack-tools.test.mjs. The page
 * wiring at the bottom only runs when a tool's form is on the page.
 *
 * Sources, checked 28 Dec 2026:
 *   Fees    faq.substack.com/p/how-do-paid-subscriptions-on-substack
 *   Images  on.substack.com/p/guide-website-customization-organization
 */
(function (root) {
  'use strict';

  // ── Names ────────────────────────────────────────────────────────────────
  var SMALL = { a: 1, an: 1, and: 1, as: 1, at: 1, but: 1, by: 1, for: 1, from: 1, in: 1, of: 1, on: 1, or: 1, the: 1, to: 1, with: 1 };

  function clean(v, max) {
    return String(v == null ? '' : v).replace(/[<>"`{}\[\]\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 40);
  }

  // Title case that leaves words the writer already capitalised (AI, iPhone).
  function titleCase(s) {
    return clean(s).split(' ').map(function (w, i) {
      if (/[A-Z]/.test(w)) return w;
      if (i > 0 && SMALL[w]) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }

  // Substack addresses are letters and digits only: a hyphen in the address
  // is dropped (checked against live addresses).
  function address(name) {
    return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/&/g, 'and').replace(/[^a-z0-9]/g, '').slice(0, 40);
  }

  // {T} topic, {A} audience, {N} your name.
  var STYLES = {
    clear: ['{T}, Explained', 'Plain {T}', 'The {T} Letter', 'The {T} Brief', '{T} Made Simple', 'Practical {T}', 'The {T} Field Guide', '{T} from Scratch', 'Better {T}', 'The {T} Handbook',
      '{T} for {A}', 'The {A} Guide to {T}'],
    rhythm: ['{T} Weekly', 'The Sunday {T} Letter', 'Monday {T} Memo', 'Five-Minute {T}', 'One Good {T} Idea', 'Three Things on {T}', 'First Friday {T}', 'The Weekly {T} Teardown', '{T} Before Breakfast', 'Ten Minutes of {T}'],
    story: ['Inside {T}', 'The {T} Notebook', '{T} Out Loud', 'Dispatches from {T}', 'The {T} Files', 'Second Thoughts on {T}', '{T}, Off the Record', 'Between Drafts: {T}', 'The Long View on {T}', 'What {T} Taught Me', 'Letters to {A}'],
    personal: ['{N} on {T}', 'Notes from {N}', 'The {N} Letter', '{N} Writes About {T}', '{T} with {N}', '{N}’s {T} Notebook', 'Dear Reader, from {N}', 'The {N} Report'],
  };

  // A small seeded generator, so "More names" gives a new but repeatable set.
  function rng(seed) {
    var t = seed >>> 0;
    return function () {
      t = (t + 0x6D2B79F5) >>> 0;
      var r = Math.imul(t ^ (t >>> 15), 1 | t);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(list, rand) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rand() * (i + 1)); var x = a[i]; a[i] = a[j]; a[j] = x; }
    return a;
  }

  function names(opts) {
    var o = opts || {};
    var T = titleCase(o.topic), A = titleCase(o.audience), N = titleCase(o.name);
    if (!T) return [];
    var wanted = STYLES[o.style] ? [o.style] : Object.keys(STYLES);
    var rand = rng((Number(o.seed) || 0) + 1);
    var pools = wanted.map(function (k) {
      return shuffle(STYLES[k].filter(function (p) {
        return (A || p.indexOf('{A}') < 0) && (N || p.indexOf('{N}') < 0);
      }), rand).map(function (p) { return { pattern: p, style: k }; });
    });
    // Take turns between styles, so every set is mixed.
    var out = [], seen = {}, count = o.count || 12;
    for (var i = 0; out.length < count && pools.some(function (p) { return p.length > i; }); i++) {
      for (var k = 0; k < pools.length && out.length < count; k++) {
        var it = pools[k][i];
        if (!it) continue;
        var name = it.pattern.replace('{T}', T).replace('{A}', A).replace('{N}', N).replace(/\bThe The\b/g, 'The');
        if (seen[name]) continue;
        seen[name] = 1;
        out.push({ name: name, style: it.style, address: address(name) });
      }
    }
    return out;
  }

  // ── Earnings ─────────────────────────────────────────────────────────────
  // Substack takes 10% of paid subscriptions. Stripe, which processes the
  // cards, takes 2.9% + $0.30 a payment plus a fee on recurring billing.
  var FEES = { substack: 0.10, card: 0.029, perPayment: 0.30, billing: 0.005 };

  function num(v, d) { var n = Number(v); return isFinite(n) && n >= 0 ? n : (d || 0); }

  // Everything is worked out per year, then divided, because an annual plan is
  // one payment (one 30-cent fee) and a monthly plan is twelve.
  function earnings(opts) {
    var o = opts || {};
    var subs = Math.floor(num(o.subscribers));
    var monthly = num(o.monthly);
    // A blank yearly price means two months free, the usual discount.
    var annual = o.annual == null || o.annual === '' ? monthly * 10 : num(o.annual);
    var share = Math.min(1, num(o.annualShare));
    var billing = o.billing == null ? FEES.billing : num(o.billing);
    var onAnnual = subs * share, onMonthly = subs - onAnnual;
    var gross = onMonthly * monthly * 12 + onAnnual * annual;
    var payments = (monthly > 0 ? onMonthly * 12 : 0) + (annual > 0 ? onAnnual : 0);
    var substack = gross * FEES.substack;
    var stripe = gross * (FEES.card + billing) + payments * FEES.perPayment;
    var net = gross - substack - stripe;
    return {
      gross: gross, substack: substack, stripe: stripe, net: net,
      netMonthly: net / 12, grossMonthly: gross / 12,
      keep: gross > 0 ? net / gross : 0,
    };
  }

  // A flat-fee platform is cheaper than a 10% share once 10% of what you earn
  // each month is more than its monthly price.
  function breakEven(flatMonthly) { return num(flatMonthly) / FEES.substack; }

  // ── Image sizes ──────────────────────────────────────────────────────────
  // `official` rows are Substack's own numbers. The rest are widely reported
  // by writers and labelled that way on the page.
  var IMAGES = [
    { id: 'logo', name: 'Logo', w: 256, h: 256, ratio: 1, official: true, tip: 'Square, with a transparent background.' },
    { id: 'wordmark', name: 'Wordmark', w: 1344, h: 256, ratio: 21 / 4, wide: true, official: true, tip: 'No wider than 21:4.' },
    { id: 'cover', name: 'Cover photo', w: 600, h: 600, ratio: 1, official: true, tip: 'Shown on your welcome page.' },
    { id: 'preview', name: 'Social and post preview', w: 1456, h: 1048, minW: 420, minH: 300, ratio: 14 / 10, official: true, tip: 'The picture people see in feeds and link previews.' },
    { id: 'banner', name: 'Email banner', w: 1100, h: 220, ratio: 5, official: false, tip: 'Sits at the top of your emails.' },
  ];

  function checkImage(w, h) {
    w = num(w); h = num(h);
    if (!w || !h) return [];
    var r = w / h;
    return IMAGES.map(function (s) {
      var big = w >= s.w && h >= s.h;
      var usable = big || (s.minW && w >= s.minW && h >= s.minH);
      // A wordmark can be up to 21:4. Substack sets no lower limit, but under
      // about 3:1 it is a photo, not a name, so don't call that a fit.
      var shape = s.wide ? r <= s.ratio * 1.02 && r >= 3 : Math.abs(r - s.ratio) / s.ratio <= 0.05;
      var notes = [];
      if (!usable) notes.push('Too small: needs at least ' + (s.minW || s.w) + ' × ' + (s.minH || s.h) + '.');
      else if (!big) notes.push('Above the minimum, but ' + s.w + ' × ' + s.h + ' looks sharper.');
      if (!shape) notes.push(s.wide ? 'Wrong shape: a wordmark is long and thin, up to 21:4.' : 'Substack will crop it: the shape should be ' + label(s) + '.');
      return { id: s.id, name: s.name, status: !usable ? 'no' : (big && shape ? 'yes' : 'crop'), note: notes.join(' ') || s.tip };
    });
  }
  function label(s) { return s.ratio === 1 ? 'square' : s.id === 'preview' ? '14:10' : s.id === 'banner' ? '5:1' : '21:4'; }

  root.SonaTools = {
    names: names, address: address, titleCase: titleCase, STYLES: STYLES,
    earnings: earnings, breakEven: breakEven, FEES: FEES,
    IMAGES: IMAGES, checkImage: checkImage,
  };

  // ── Page wiring ──────────────────────────────────────────────────────────
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function wireNames() {
    var form = $('ng-form'), list = $('ng-list'), status = $('ng-status'), more = $('ng-more');
    if (!form) return;
    var seed = 0;
    function draw() {
      var found = names({ topic: $('ng-topic').value, audience: $('ng-audience').value, name: $('ng-name').value, style: $('ng-style').value, seed: seed });
      if (!found.length) { status.textContent = 'Type what your newsletter is about first.'; $('ng-topic').focus(); return; }
      list.textContent = '';
      found.forEach(function (f) {
        var li = el('li', 'ng-item');
        var main = el('div', 'ng-main');
        main.appendChild(el('b', '', f.name));
        main.appendChild(el('small', '', f.address + '.substack.com'));
        li.appendChild(main);
        var copy = el('button', 'mini', 'Copy');
        copy.type = 'button';
        copy.setAttribute('aria-label', 'Copy ' + f.name);
        copy.addEventListener('click', function () {
          var done = function (ok) { copy.textContent = ok ? 'Copied' : 'Select it'; setTimeout(function () { copy.textContent = 'Copy'; }, 1600); };
          if (navigator.clipboard) navigator.clipboard.writeText(f.name).then(function () { done(true); }, function () { done(false); });
          else done(false);
        });
        li.appendChild(copy);
        var see = el('a', 'mini', 'Check address');
        see.href = 'https://' + f.address + '.substack.com/';
        see.target = '_blank'; see.rel = 'noopener nofollow';
        see.setAttribute('aria-label', 'Check whether ' + f.address + '.substack.com is taken (opens Substack)');
        li.appendChild(see);
        list.appendChild(li);
      });
      status.textContent = found.length + ' names. “Check address” opens Substack: a “Not Found” page means the address is free.';
      more.hidden = false;
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); seed = 0; draw(); });
    more.addEventListener('click', function () { seed += 1; draw(); });
  }

  function wireEarnings() {
    var form = $('ec-form');
    if (!form) return;
    var money = function (n) {
      var d = n >= 1000 || Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2;   // $59, $389.60, $4,675
      return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    };
    function draw() {
      var r = earnings({
        subscribers: $('ec-subs').value, monthly: $('ec-monthly').value, annual: $('ec-annual').value,
        annualShare: num($('ec-share').value) / 100, billing: num($('ec-billing').value) / 100,
      });
      $('ec-net').textContent = money(r.netMonthly);
      $('ec-net-year').textContent = money(r.net) + ' a year';
      $('ec-gross').textContent = money(r.grossMonthly);
      $('ec-substack').textContent = '−' + money(r.substack / 12);
      $('ec-stripe').textContent = '−' + money(r.stripe / 12);
      $('ec-keep').textContent = r.gross > 0 ? (r.keep * 100).toFixed(1) + '% of what readers pay' : '';
      $('ec-share-out').textContent = $('ec-share').value + '%';
      var flat = num($('ec-flat').value);
      $('ec-even').textContent = flat > 0
        ? 'A platform that costs ' + money(flat) + ' a month and takes no share is cheaper than Substack’s 10% once you earn more than ' + money(breakEven(flat)) + ' a month. You now earn ' + money(r.grossMonthly) + '.'
        : 'Enter another platform’s monthly price to see when it would cost you less than Substack’s 10%.';
    }
    form.addEventListener('input', draw);
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    draw();
  }

  function wireImages() {
    var input = $('is-file'), drop = $('is-drop'), out = $('is-out');
    if (!input) return;
    var MARK = { yes: 'Fits', crop: 'Will be cropped or soft', no: 'Too small' };
    function read(file) {
      if (!file) return;
      if (!/^image\//.test(file.type)) { out.textContent = 'That isn’t an image. Try a PNG, JPG, GIF or WebP.'; return; }
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        out.textContent = '';
        out.appendChild(el('p', 'is-size', 'Your image is ' + img.naturalWidth + ' × ' + img.naturalHeight + ' pixels.'));
        var ul = el('ul', 'hooks');
        checkImage(img.naturalWidth, img.naturalHeight).forEach(function (r) {
          var li = el('li', 'is-row');
          li.appendChild(el('b', '', r.name));
          li.appendChild(el('span', 'is-tag ' + r.status, MARK[r.status]));
          li.appendChild(el('small', '', r.note));
          ul.appendChild(li);
        });
        out.appendChild(ul);
        URL.revokeObjectURL(url);
      };
      img.onerror = function () { out.textContent = 'Your browser couldn’t open that image. Try a PNG or JPG.'; URL.revokeObjectURL(url); };
      img.src = url;
    }
    input.addEventListener('change', function () { read(input.files[0]); });
    ['dragover', 'dragenter'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { read(e.dataTransfer.files[0]); });
  }

  function start() { wireNames(); wireEarnings(); wireImages(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window !== 'undefined' ? window : globalThis);
