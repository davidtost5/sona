/* Sona — Note Booster: score a Substack note and show what to fix.
 *
 * Runs entirely in the browser (and in Node for tests). No model, no network.
 * It checks a note against what the research says moves Substack notes:
 *
 *   - Hook type alone barely predicts success (writebuildscale, 27M notes,
 *     Jul 2026): question / number / "I" openers appear at the same rate in
 *     bestseller and non-bestseller notes. What does show up in the top notes
 *     is one short, standalone first line with tension in it.
 *   - Winners run a little longer: ~170–280 characters (same study).
 *   - Comments come from a direct, low-effort question with an obvious answer
 *     format, not from cleverness (same study: 414 comments on 50 likes).
 *   - Restacks drive distribution since late 2025, and people restack a line
 *     they want to be seen agreeing with: a short, quotable, opinionated line.
 *   - Eden's top Substack notes this quarter share the same skeleton:
 *     contrarian or concrete first line → blank line → 2–5 short lines → a
 *     punchy last line.
 *
 * The score is a checklist, not a prediction. Real virality is about one note
 * in ten thousand; this raises the odds, it can't promise the top spot.
 *
 *   SonaBoost.score(text) → { score, grade, chars, checks[], goals{} }
 *   SonaBoost.reformat(text) → the note with one idea per line
 *   SonaBoost.endings(text) → comment-bait closing questions for this note
 */
(function (root) {
  'use strict';

  var THROAT = /^(so|hey|hi|quick (thought|note|reminder)|just (wanted|a|published|posted)|new post|i just|today i|ok so|okay so|reminder:|psa:?|a thought:?|thoughts on)\b/i;
  var TENSION = /\b(most|everyone|nobody|no one|never|always|stop|don'?t|isn'?t|aren'?t|wasn'?t|won'?t|can'?t|not|wrong|myth|lie|truth|secret|mistake|actually|overrated|underrated|instead|unpopular|hard truth|nobody tells|(will|can|could) change|the (best|worst|only|one)|everything|every (day|single)|literally|forever)\b/i;
  var PIVOT = /(^|\n|[.!?]\s+)(but|however|until|then|yet|instead|turns out|the problem|the truth|here'?s the thing|and yet|that changed|what nobody|the real|it'?s not|it isn'?t)\b/i;
  var BEG = /\b(like (and|&) restack|please (restack|share|like|subscribe)|smash|hit (the )?like|restack (this|if))\b/i;
  var LINK = /https?:\/\/|\bwww\.|\.substack\.com\b/i;
  var HASHTAG = /(^|\s)#[a-z]/i;
  var SUBSCRIBE_HOOK = /\b(i write (about|every)|my newsletter|subscribe|every (week|sunday|monday|tuesday|wednesday|thursday|friday|saturday)|in (this|my|today'?s) (post|essay|issue|piece)|full (post|breakdown|essay)|i wrote)\b/i;

  function lines(t) { return String(t).split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean); }
  function sentences(t) {
    return String(t).trim().split(/\n+|(?<=[.!?])\s+/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 1; });
  }
  function wordCount(s) { return (String(s).match(/[\w'’-]+/g) || []).length; }

  function analyse(text) {
    var t = String(text || '').trim();
    var ls = lines(t);
    var ss = sentences(t);
    var first = ss[0] || '';
    var last = ss[ss.length - 1] || '';
    var firstLine = ls[0] || '';
    var shortLines = ss.filter(function (s) { return wordCount(s) <= 14; });
    return {
      t: t, chars: t.length, lines: ls, sentences: ss, first: first, last: last, firstLine: firstLine,
      firstWords: wordCount(first),
      hookStandsAlone: ls.length > 1 && wordCount(firstLine) <= 20,
      longestLine: ls.reduce(function (m, l) { return Math.max(m, wordCount(l)); }, 0),
      quotable: shortLines.filter(function (s, i) { return i > 0 || ss.length === 1; }),
      numbers: (t.match(/\b\d[\d,.]*\s?(%|k|x|×)?/gi) || []).length,
    };
  }

  // Each check: weight (sums to 100), which goals it feeds, and a fix that is
  // specific enough to act on.
  function checks(a) {
    var endsQuestion = /\?\s*$/.test(a.last);
    var easyQuestion = endsQuestion && wordCount(a.last) <= 14;
    return [
      { id: 'hook-short', label: 'First line is short enough to read before the scroll', weight: 15, goals: ['likes', 'restacks'],
        pass: a.firstWords > 0 && a.firstWords <= 12,
        tip: a.firstWords > 12 ? 'Cut the first line to 12 words or fewer (it is ' + a.firstWords + '). Move the context to line two.' : '' },
      { id: 'hook-tension', label: 'Hook carries tension: a claim someone could disagree with, or a concrete detail', weight: 15, goals: ['likes', 'restacks', 'comments'],
        pass: TENSION.test(a.first) || /\d/.test(a.first),
        tip: 'Open with the sharpest claim in the note, the one a reader might push back on, or a specific number. Generic openers get scrolled.' },
      { id: 'no-throat', label: 'No throat-clearing opener', weight: 8, goals: ['likes'],
        pass: !THROAT.test(a.first),
        tip: 'Delete the warm-up ("So…", "Quick thought", "I just published…"). Start on the point.' },
      { id: 'hook-alone', label: 'Hook sits on its own line', weight: 8, goals: ['likes'],
        pass: a.hookStandsAlone,
        tip: 'Put a line break after the first sentence so it reads as a headline.' },
      { id: 'length', label: 'Length in the winning range (120–400 characters)', weight: 10, goals: ['likes', 'restacks'],
        pass: a.chars >= 120 && a.chars <= 400,
        tip: a.chars < 120 ? 'Add one concrete line (an example, a number, what happened). Top notes average ~170–280 characters.'
                           : 'Trim toward 400 characters. Notes that need a "see more" lose most readers before the payoff.' },
      { id: 'whitespace', label: 'One idea per line, no wall of text', weight: 8, goals: ['likes'],
        pass: a.lines.length >= 3 && a.longestLine <= 30,
        tip: 'Break it into short lines. One sentence per line, with blank lines between beats.' },
      { id: 'turn', label: 'Has a turn (but / instead / the truth is)', weight: 8, goals: ['restacks', 'likes'],
        pass: PIVOT.test(a.t),
        tip: 'Add a turn halfway: state the common belief, then flip it ("But…", "Instead…").' },
      { id: 'quotable', label: 'Has a short, quotable line worth restacking', weight: 10, goals: ['restacks', 'subscribers'],
        pass: a.quotable.length > 0 && wordCount(a.last) <= 14,
        tip: 'End on a line under 14 words that stands on its own. People restack the line they want to be seen agreeing with.' },
      { id: 'specific', label: 'Concrete detail (a number, a time, a name)', weight: 6, goals: ['subscribers', 'restacks'],
        pass: a.numbers > 0,
        tip: 'Add one specific: how long, how many, how much. Specifics read as earned experience.' },
      { id: 'question', label: 'Invites an easy reply', weight: 6, goals: ['comments'],
        pass: easyQuestion,
        tip: endsQuestion ? 'Make the closing question easier to answer, under 14 words, with an obvious answer format (a number, a word, A or B).'
                          : 'End with a direct, easy question that has an obvious answer format: "Which one are you?", "What would you add?"' },
      { id: 'no-beg', label: 'No begging for likes or restacks, no hashtags', weight: 3, goals: ['restacks'],
        pass: !BEG.test(a.t) && !HASHTAG.test(a.t),
        tip: 'Drop "like and restack" and hashtags. They read as low-status on Substack.' },
      { id: 'no-link', label: 'No raw link in the note body', weight: 3, goals: ['likes', 'subscribers'],
        pass: !LINK.test(a.t),
        tip: 'Move the link into a reply, or restack your post with this note as the comment, so the note itself stays native.' },
    ];
  }

  function goalScores(cs, a) {
    var goals = { likes: 0, restacks: 0, comments: 0, subscribers: 0 };
    var max = { likes: 0, restacks: 0, comments: 0, subscribers: 0 };
    cs.forEach(function (c) {
      c.goals.forEach(function (g) { max[g] += c.weight; if (c.pass) goals[g] += c.weight; });
    });
    // Subscribers also need a reason to click the name: a promise of more.
    max.subscribers += 10;
    if (SUBSCRIBE_HOOK.test(a.t)) goals.subscribers += 10;
    var out = {};
    Object.keys(goals).forEach(function (g) { out[g] = max[g] ? Math.round(goals[g] / max[g] * 100) : 0; });
    return out;
  }

  function score(text) {
    var a = analyse(text);
    if (!a.t) return { score: 0, grade: '—', chars: 0, checks: [], goals: { likes: 0, restacks: 0, comments: 0, subscribers: 0 } };
    var cs = checks(a);
    var total = cs.reduce(function (s, c) { return s + (c.pass ? c.weight : 0); }, 0);
    var grade = total >= 85 ? 'A' : total >= 70 ? 'B' : total >= 50 ? 'C' : 'D';
    return {
      score: total, grade: grade, chars: a.chars,
      checks: cs.map(function (c) { return { id: c.id, label: c.label, weight: c.weight, pass: c.pass, tip: c.pass ? '' : c.tip, goals: c.goals }; }),
      goals: goalScores(cs, a),
    };
  }

  // One sentence per line, blank line after the hook. Keeps the writer's words.
  function reformat(text) {
    var ss = sentences(text);
    if (!ss.length) return '';
    return [ss[0], ''].concat(ss.slice(1)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Closing questions with an obvious answer format, picked by note shape.
  function endings(text) {
    var a = analyse(text);
    var out = [];
    if (/\b(\d+|three|four|five|six|seven)\s+\w+/i.test(a.t)) out.push('Which one hits closest for you?');
    if (TENSION.test(a.first)) out.push('Agree or disagree?');
    if (/\b(i|my)\b/i.test(a.t)) out.push('Has this happened to you too?');
    out.push('What would you add?');
    out.push('What’s yours? One word.');
    return out.filter(function (q, i) { return out.indexOf(q) === i; }).slice(0, 4);
  }

  // ─── Free rewriter (no model) ───
  // Rebuilds the note from the writer's own sentences: strongest line first,
  // warm-up/links/hashtags/begging removed, one idea per line, then a
  // closing move per goal. It never invents facts; anything it can't know
  // stays a [bracketed slot] for the writer to fill.

  var STOP = ('a an the and or but if of to in on for with is are was were be been being it its this that these those you your i me my we our they them he she as at by from so than then there here what how why when who just really very can will would could should do does did have has had not no about into over more most some any all one get got make made thing things way lot also').split(' ');
  var STOPSET = {}; STOP.forEach(function (w) { STOPSET[w] = true; });

  function clean(s) {
    return String(s)
      .replace(/https?:\/\/\S+|\bwww\.\S+/gi, '')
      .replace(/(^|\s)#[\w-]+/g, ' ')
      .replace(/\s{2,}/g, ' ').trim();
  }
  function isNoise(s) {
    return BEG.test(s) || wordCount(s) === 0
      || /^(check it out|link (below|in)|read (it|more) here|full post|new post)\b/i.test(s)
      || /^(so )?i (just )?(published|posted|wrote|dropped|shared) (a |my )?(new )?(post|piece|article|essay|issue)\b/i.test(s);
  }
  function stripThroat(s) {
    var out = s.replace(/^(so|ok(ay)? so|hey( everyone)?|hi( all)?|quick (thought|note)|a thought|psa|reminder)[,:.!\s-]+/i, '');
    return out.charAt(0).toUpperCase() + out.slice(1);
  }
  function hookStrength(s, idx) {
    var w = wordCount(s);
    var n = 0;
    if (TENSION.test(s)) n += 3;
    if (/\d/.test(s)) n += 2;
    if (w >= 4 && w <= 12) n += 2; else if (w <= 16) n += 1;
    if (THROAT.test(s)) n -= 4;
    if (/\?$/.test(s)) n -= 1; // questions work better as the close
    if (idx === 0) n += 0.5;   // tie-break toward the writer's own order
    return n;
  }

  // Most-repeated content words, as a short topic phrase for slot filling.
  function topicOf(text) {
    var words = (String(text).toLowerCase().match(/[a-z][a-z'’-]{2,}/g) || []).filter(function (w) { return !STOPSET[w]; });
    var freq = {};
    words.forEach(function (w, i) {
      freq[w] = (freq[w] || 0) + 1;
      if (i && !STOPSET[words[i - 1]]) { var bg = words[i - 1] + ' ' + w; freq[bg] = (freq[bg] || 0) + 1.6; }
    });
    var best = Object.keys(freq).sort(function (a, b) { return freq[b] - freq[a] || b.length - a.length; })[0];
    return best || '';
  }

  // Hook frames from notes that beat their author's baseline 4-8x (Eden, Q4
  // 2026) plus the strongest Substack title skeletons. [topic] is filled from
  // the note; every other slot stays for the writer.
  var NOTE_FRAMES = [
    { move: 'Advice flip', frame: 'The advice is always "[common advice about topic]."\n\nNobody ever says "[your better version]."' },
    { move: 'Myth vs. truth', frame: 'You don\'t get better at [topic] by [what people do].\n\nYou get better by [what actually works].' },
    { move: 'Bold promise', frame: '[One small habit] will change your [topic].\n\nLiterally.' },
    { move: 'Hidden cost', frame: '[Common goal in topic] cost me [something real].' },
    { move: 'Nobody tells you', frame: 'Nobody tells you this about [topic]:\n\n[the uncomfortable truth].' },
    { move: 'Proof first', frame: 'I [did X] for [time].\n\nHere\'s the one thing about [topic] that actually mattered:' },
    { move: 'Two camps', frame: 'There are two kinds of people in [topic]:\n\nThose who [A].\nAnd those who [B].' },
    { move: 'Stop / start', frame: 'Stop [over-invested habit in topic].\n\nStart [the thing that compounds].' },
  ];
  var TITLE_FRAMES = [
    { move: 'One artifact, big result', frame: 'One [post / note / email] brought in [number] [readers / subscribers]. Look at what it said.' },
    { move: 'Proof across contexts', frame: 'I [did X] in [N] completely different [situations]. Here\'s what I know about [topic]' },
    { move: 'Unconventional path', frame: 'How to [get the outcome] in [topic] without [the usual requirement]' },
    { move: 'Confession', frame: '[Common advice in topic] cost me everything.' },
    { move: 'Reframe', frame: 'Why great [people] are [doing X], not [doing Y]' },
    { move: 'Fast result + hindsight', frame: 'How I [reached a result] in [N months] — and what I\'d do differently starting from zero' },
    { move: 'Obsolescence', frame: 'Nobody wants your [old way of doing topic] anymore' },
    { move: 'Insider explainer', frame: 'I finally understand how [topic] really works (and now everything makes sense)' },
  ];
  function fill(frame, topic) {
    if (!topic) return frame;
    // "[topic]" becomes the topic; "[common advice in topic]" keeps its slot
    // but names the topic inside it.
    return frame.replace(/\[topic\]/g, topic).replace(/\[([^\]]*?)\btopic\]/g, '[$1' + topic + ']');
  }
  function hookOptions(text, opts) {
    var topic = topicOf(text);
    var own = ((opts && opts.playbook && opts.playbook.hookPatterns) || '').split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean)
      .map(function (f) { return { move: 'From your Playbook', frame: fill(f, topic) }; });
    return own.concat(NOTE_FRAMES.map(function (f) { return { move: f.move, frame: fill(f.frame, topic) }; })).slice(0, 8);
  }
  function titleOptions(text) {
    var topic = topicOf(text);
    return TITLE_FRAMES.map(function (f) { return { move: f.move, frame: fill(f.frame, topic) }; });
  }

  function rewrite(text, opts) {
    opts = opts || {};
    var raw = sentences(text).map(clean).filter(function (s) { return s && !isNoise(s); }).map(stripThroat).filter(Boolean);
    if (!raw.length) return [];
    var ranked = raw.map(function (s, i) { return { s: s, i: i, n: hookStrength(s, i) }; }).sort(function (a, b) { return b.n - a.n || a.i - b.i; });
    var hook = ranked[0].s;
    var rest = raw.filter(function (s) { return s !== hook; });
    var questions = rest.filter(function (s) { return /\?$/.test(s); });
    rest = rest.filter(function (s) { return !/\?$/.test(s); });
    // Close on the shortest remaining line under 14 words: the quotable one.
    var closer = rest.slice().filter(function (s) { return wordCount(s) <= 14; }).sort(function (a, b) { return wordCount(a) - wordCount(b); })[0];
    var middle = rest.filter(function (s) { return s !== closer; });
    // Keep the body inside ~400 characters by dropping the longest middle lines.
    while (middle.length > 1 && [hook].concat(middle, closer || []).join('\n\n').length > 380) {
      var longest = middle.reduce(function (m, s) { return s.length > m.length ? s : m; }, middle[0]);
      middle = middle.filter(function (s) { return s !== longest; });
    }
    var body = [hook].concat(middle, closer ? [closer] : []);
    var endQ = questions.filter(function (q) { return wordCount(q) <= 14; })[0] || endings(text)[0];
    var topic = topicOf(text);
    var pointer = 'I write about ' + (topic || '[your topic]') + ' every [week]. More where this came from.';
    var join = function (arr) { return arr.join('\n\n'); };
    var out = [
      { goal: 'likes', move: 'Strongest line first', text: join(body) },
      // Restacks: the tightest version, hook and quotable close only.
      { goal: 'restacks', move: 'Tight and quotable', text: join(closer ? [hook, closer] : [hook, '[One line under 14 words that sums it up.]']) },
      { goal: 'comments', move: 'Easy question', text: join(body.concat([endQ])) },
      { goal: 'subscribers', move: 'Promise of more', text: join(body.concat([pointer])) },
    ];
    var banned = ((opts.playbook && opts.playbook.bannedPhrases) || '').split(/[,\n]+/).map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
    return out.map(function (v) {
      var hits = banned.filter(function (b) { return v.text.toLowerCase().indexOf(b) !== -1; });
      return Object.assign(v, { score: score(v.text).score, banned: hits });
    });
  }

  // ─── Articles: title, subtitle, opening ───
  // From Eden's top Substack posts (Q4 2026, 3-140x outliers): titles carry a
  // number, a personal proof ("I grew…", "How I…") or a reversal ("…not…");
  // openings drop the reader into a scene, a date or a number in sentence one
  // ("In 1988, a young doctor…"), never "Subscribe now" or "I've been thinking".
  var SATURATED = /(how i grew|became a (substack )?bestseller|algorithm|make money on substack without)/i;
  function scoreArticle(input) {
    var title = String((input && input.title) || '').trim();
    var subtitle = String((input && input.subtitle) || '').trim();
    var body = String((input && input.body) || '').trim();
    var opening = sentences(body.replace(/^(subscribe now|share|get the app)\s*/i, ''))[0] || '';
    var rawFirst = sentences(body)[0] || '';
    var cs = [
      { id: 't-length', label: 'Title is 30–75 characters', weight: 12, pass: title.length >= 30 && title.length <= 75,
        tip: title.length < 30 ? 'Say more in the title: who it is for, or the result.' : 'Cut the title under 75 characters so it does not truncate in the feed and inbox.' },
      { id: 't-specific', label: 'Title has a number or a named specific', weight: 14, pass: /\d/.test(title),
        tip: 'Put a real number in the title: how many, how long, how much.' },
      { id: 't-proof', label: 'Title shows earned proof (I did / How I / One X did Y)', weight: 12, pass: /^(i|how i|one|my)\b|\bi (built|grew|tried|spent|quit|learned|did)\b/i.test(title),
        tip: 'Lead with what you did: "I…", "How I…", "One… brought in…". Proof beats promises.' },
      { id: 't-tension', label: 'Title has tension (not / nobody / without / cost)', weight: 12, pass: /\b(not|nobody|no one|without|cost|stop|wrong|never|anymore|isn'?t|aren'?t|don'?t|really)\b/i.test(title),
        tip: 'Add a reversal: "…without [the usual requirement]", "…not [the old way]", "…cost me…".' },
      { id: 't-fresh', label: 'Title avoids the saturated frames', weight: 6, pass: !SATURATED.test(title),
        tip: '"How I grew / became a bestseller / the algorithm" titles are everywhere right now. Find a different angle.' },
      { id: 's-sub', label: 'Subtitle adds the payoff the title holds back', weight: 10, pass: subtitle.length >= 25 && subtitle.toLowerCase() !== title.toLowerCase(),
        tip: 'Write a subtitle that says what the reader walks away with, in one sentence.' },
      { id: 'o-scene', label: 'First sentence drops into a scene, a date or a number', weight: 16, pass: /^(in|on|at|last|when|after|before|it was|yesterday|\d)/i.test(opening) || /\b(19|20)\d\d\b|\d/.test(opening),
        tip: 'Open on a moment: "In March, I…", "Three weeks ago…", "In 1988, a young doctor…". Not on what you have been thinking about.' },
      { id: 'o-noise', label: 'No warm-up or "Subscribe now" before the first line', weight: 10, pass: !/^(subscribe now|i'?ve been thinking|hi (all|everyone|friends)|hello|welcome|good morning|happy)/i.test(rawFirst),
        tip: 'Move "Subscribe now" and greetings below the opening paragraph. The first line is your second headline.' },
      { id: 'o-short', label: 'Opening sentence under 25 words', weight: 8, pass: opening && wordCount(opening) <= 25,
        tip: 'Split the first sentence. Short first sentences get read.' },
    ];
    var total = cs.reduce(function (n, c) { return n + (c.pass ? c.weight : 0); }, 0);
    return {
      score: total, grade: total >= 85 ? 'A' : total >= 70 ? 'B' : total >= 50 ? 'C' : 'D',
      checks: cs.map(function (c) { return { id: c.id, label: c.label, weight: c.weight, pass: Boolean(c.pass), tip: c.pass ? '' : c.tip }; }),
      titles: titleOptions(title + ' ' + subtitle + ' ' + body.slice(0, 1500)),
    };
  }

  root.SonaBoost = {
    score: score, reformat: reformat, endings: endings,
    rewrite: rewrite, hookOptions: hookOptions, titleOptions: titleOptions, topicOf: topicOf,
    scoreArticle: scoreArticle,
  };
})(typeof window !== 'undefined' ? window : globalThis);
