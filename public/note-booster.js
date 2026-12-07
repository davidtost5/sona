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

  root.SonaBoost = { score: score, reformat: reformat, endings: endings };
})(typeof window !== 'undefined' ? window : globalThis);
