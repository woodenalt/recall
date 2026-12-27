/* fsrs.js — FSRS-5 spaced-repetition scheduler (day based, no learning-step queue).
 *
 * A card's schedule state is a plain object:
 *   { s: stability (days), d: difficulty (1-10), last: ms of last review,
 *     due: ms when next due, reps: n, lapses: n }
 * A card that was never reviewed has no state (null / undefined).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FSRS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const AGAIN_DELAY = 10 * 60000; // "Again" brings the card back in ~10 minutes
  // Default FSRS-5 parameters (w0..w18)
  const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898,
    0.51655, 0.6621];
  const DECAY = -0.5;
  const FACTOR = 19 / 81;

  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function retrievability(elapsedDays, s) {
    return Math.pow(1 + FACTOR * Math.max(0, elapsedDays) / s, DECAY);
  }
  // Days until retrievability falls to `retention`.
  function intervalFor(s, retention) {
    return s / FACTOR * (Math.pow(retention, 1 / DECAY) - 1);
  }
  const initStability = (g, w) => Math.max(0.1, w[g - 1]);
  const initDifficulty = (g, w) => clamp(w[4] - Math.exp(w[5] * (g - 1)) + 1, 1, 10);

  function nextDifficulty(d, g, w) {
    const delta = -w[6] * (g - 3);
    const damped = d + delta * (10 - d) / 9;            // linear damping
    const reverted = w[7] * initDifficulty(4, w) + (1 - w[7]) * damped; // mean reversion
    return clamp(reverted, 1, 10);
  }
  function stabilitySuccess(d, s, r, g, w) {
    const hardPenalty = g === 2 ? w[15] : 1;
    const easyBonus = g === 4 ? w[16] : 1;
    return s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) *
      (Math.exp(w[10] * (1 - r)) - 1) * hardPenalty * easyBonus);
  }
  function stabilityFail(d, s, r, w) {
    const n = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp(w[14] * (1 - r));
    return Math.min(n, s);
  }
  function stabilitySameDay(s, g, w) {
    let n = s * Math.exp(w[17] * (g - 3 + w[18]));
    if (g >= 3) n = Math.max(n, s);
    return n;
  }

  /** Raw result of rating `g` (1..4) at time `now`, before interval ordering. */
  function rate(f, g, now, opt) {
    const w = opt.w || W;
    let s, d, lapses, reps;
    if (!f || !f.reps) {
      s = initStability(g, w);
      d = initDifficulty(g, w);
      lapses = 0;
      reps = 1;
    } else {
      const elapsed = Math.max(0, (now - f.last) / DAY);
      d = nextDifficulty(f.d, g, w);
      lapses = f.lapses || 0;
      reps = f.reps + 1;
      if (elapsed < 1) {
        s = stabilitySameDay(f.s, g, w);          // relearning inside the same day
      } else if (g === 1) {
        s = stabilityFail(f.d, f.s, retrievability(elapsed, f.s), w);
        lapses += 1;
      } else {
        s = stabilitySuccess(f.d, f.s, retrievability(elapsed, f.s), g, w);
      }
    }
    s = Math.max(0.1, s);
    return { s, d, last: now, reps, lapses };
  }

  /**
   * Predict all four outcomes. Returns [null, again, hard, good, easy] where each is
   * { fsrs: newState, ivlMs: ms until due, label: '10m' | '3d' | '2.1mo' }.
   */
  function preview(f, now, opt) {
    opt = opt || {};
    const retention = opt.retention || 0.9;
    const maxIvl = opt.maxIvl || 365;
    const res = [null];
    const days = [0];
    for (let g = 1; g <= 4; g++) {
      const st = rate(f, g, now, opt);
      res.push(st);
      days.push(clamp(Math.round(intervalFor(st.s, retention)), 1, maxIvl));
    }
    // Keep Hard <= Good < Easy so the buttons always make sense.
    days[2] = Math.min(days[2], days[3]);
    days[3] = Math.max(days[3], Math.min(days[2] + 1, maxIvl));
    days[4] = Math.max(days[4], Math.min(days[3] + 1, maxIvl));
    return res.map((st, g) => {
      if (!st) return null;
      const ivlMs = g === 1 ? AGAIN_DELAY : days[g] * DAY;
      return { fsrs: Object.assign(st, { due: now + ivlMs }), ivlMs, label: label(ivlMs) };
    });
  }

  function label(ms) {
    if (ms < 3600000) return Math.max(1, Math.round(ms / 60000)) + 'm';
    if (ms < DAY) return Math.round(ms / 3600000) + 'h';
    const d = ms / DAY;
    if (d < 30) return Math.round(d) + 'd';
    if (d < 365) return (Math.round(d / 30.4 * 10) / 10) + 'mo';
    return (Math.round(d / 365 * 10) / 10) + 'y';
  }

  return { DAY, W, retrievability, intervalFor, initDifficulty, initStability, rate, preview, label };
});
