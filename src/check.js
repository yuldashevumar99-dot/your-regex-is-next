import { MAX, NEWLINE, WORD, intersect, negate, pick, union } from './charset.js';
import { buildGraph, findSuspects } from './graph.js';
import { Unsupported, parse } from './parse.js';
import { compile, run } from './vm.js';

/** Roughly what the engine in your browser gets through. Only used until a real run gives a real number. */
const STEPS_PER_SECOND = 1_000_000_000;

/**
 * @typedef {{ prefix: string, pump: string, suffix: string }} Attack
 * @typedef {{ length: number, steps: number }} Point
 * @typedef {{
 *   verdict: 'exponential' | 'polynomial',
 *   degree: number,       // 2 means twice the text takes four times as long. Infinity for exponential.
 *   factor: number,       // How much one more character multiplies the work. 1 for polynomial.
 *   attack: Attack,
 *   length: number,       // About this many characters freeze it for a second.
 *   spans: [number, number][],
 *   curve: Point[],
 * }} Problem
 * @typedef {Problem | { verdict: 'fine' } | { verdict: 'unknown', reason: string }} Result
 */

/** The attack with about this many characters. @param {Attack} attack @param {number} length */
export function build({ prefix, pump, suffix }, length) {
  return prefix + pump.repeat(Math.max(1, Math.round((length - prefix.length - suffix.length) / pump.length))) + suffix;
}

/**
 * Can somebody freeze this regex? If yes, the result holds the text that does it.
 * @param {string} source @param {string} [flags] @returns {Result}
 */
export function check(source, flags = '') {
  let regex;
  try {
    regex = parse(source, flags);
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    return { verdict: 'unknown', reason: error.message };
  }
  const graph = buildGraph(regex);
  const { suspects, complete } = findSuspects(graph);
  if (!suspects.length) return complete ? { verdict: 'fine' } : { verdict: 'unknown', reason: 'too big to search completely' };

  const program = compile(regex);
  const { starts, endings } = edges(graph.sets, forbidden(regex.node));

  // A suspect is only a theory. Give each one a quick try and keep those that really get slower.
  /** @type {{ attack: Attack, score: number, spans: [number, number][], loop: boolean }[]} */
  const real = [];
  for (const { prefix, pump, spans, kind } of suspects.slice(0, 60)) {
    attempt: for (const text of pumps(pump, graph.sets, source)) for (const start of prefix ? [''] : starts) for (const suffix of endings) {
      const attack = { prefix: start + prefix, pump: text, suffix };
      const score = tryOut(program, attack);
      if (!score) continue;
      real.push({ attack, score, spans, loop: kind === 'loop' });
      break attempt;
    }
  }
  real.sort((a, b) => a.score - b.score);

  /** @type {Problem | undefined} */
  let worst;
  for (const { attack, score, spans, loop } of real.slice(0, 3)) {
    if (worst && score > worst.length) break; // Sorted, so the others need even more.
    const found = measure(program, attack, loop);
    if (found && (!worst || found.length < worst.length)) worst = { ...found, spans };
    if (worst?.verdict === 'exponential') break;
  }
  if (worst) return worst;
  return complete ? { verdict: 'fine' } : { verdict: 'unknown', reason: 'too big to search completely' };
}

/** @typedef {import('./charset.js').Set} Set */

const char = (/** @type {number} */ c) => (c < 0 ? [] : [String.fromCodePoint(c)]);

/**
 * The graph says which characters each step allows, and usually any of them will do. Not always:
 * in /.*[^>]/ only a row of > gets nowhere. So try characters from every corner of the regex.
 * @param {Set[]} steps @param {Set[]} sets @param {string} source
 */
function pumps(steps, sets, source) {
  const corners = [...sets.slice(0, 10), WORD, NEWLINE].flatMap((s) => [s, negate(s)]);
  const spell = (/** @type {Set | null} */ corner) => steps.map((step) => {
    const c = corner ? pick(intersect(step, corner)) : -1;
    return String.fromCodePoint(c < 0 ? pick(step) : c);
  }).join('');
  const texts = [...new Set([spell(null), ...corners.map(spell)])].slice(0, 12);
  // \b only opens where a word begins or ends, so the text has to change all the time.
  return /\\b/i.test(source) ? [...texts, ...texts.slice(1).map((t) => texts[0] + t), ...texts.slice(1).map((t) => t + texts[0])] : texts;
}

/** Beginnings and endings that might make the match fail at the last moment. @param {Set[]} sets @param {string[]} forbidden */
function edges(sets, forbidden) {
  const narrow = sets.filter((s) => s.length && s[s.length - 1][1] !== MAX);
  const never = char(pick(negate(union(...narrow))));
  const outside = sets.slice(0, 10).flatMap((s) => char(pick(negate(s))));
  const within = sets.slice(0, 8).flatMap((s) => char(pick(s)));
  const last = never[0] ?? '\n';
  const endings = [...never, ...outside, '', ...forbidden, '\n', '\n\n', ...within, ...within.map((c) => c + last), ...within.map((c) => last + c), '\na\n', `\n${last}\n`, '\r'];
  return { starts: ['', ...never], endings: [...new Set(endings)] };
}

/** In a+(?!.*end) the match only fails if the text does end with "end". @param {import('./parse.js').Node} n @returns {string[]} */
function forbidden(n) {
  const here = n.type === 'look' && n.negative && !n.behind ? [shortestText(n.node)] : [];
  const below = 'node' in n ? [n.node] : n.type === 'seq' ? n.items : n.type === 'alt' ? n.options : [];
  return [...here, ...below.flatMap(forbidden)].filter((s, i, all) => s && all.indexOf(s) === i).slice(0, 6);
}

/** The shortest text this node accepts, more or less. @param {import('./parse.js').Node} n @returns {string} */
function shortestText(n) {
  if (n.type === 'set') return char(pick(n.set)).join('');
  if (n.type === 'seq') return n.items.map(shortestText).join('');
  if (n.type === 'alt') return n.options.map(shortestText).reduce((a, b) => (b.length < a.length ? b : a));
  if (n.type === 'repeat') return shortestText(n.node).repeat(Math.min(n.min, 50));
  return n.type === 'group' ? shortestText(n.node) : '';
}

/** About how many characters this attack needs, or 0 if it doesn't work. @param {ReturnType<typeof compile>} program @param {Attack} attack */
function tryOut(program, attack) {
  const fixed = attack.prefix.length + attack.suffix.length;
  /** @type {Point[]} */
  const points = [];
  for (const rounds of [6, 12, 24, 48, 96, 192]) {
    const length = fixed + rounds * attack.pump.length;
    if (length > 8000 && points.length > 2) break;
    const { steps, stopped, matched } = run(program, build(attack, length), 400_000);
    if (stopped) return length;
    if (matched && steps < 8 * length) return 0;
    points.push({ length, steps });
    if (rounds === 24 && steps < 2.2 * points[1].steps) return 0;
  }
  const [a, b] = points.slice(-2);
  const slope = Math.log(b.steps / a.steps) / Math.log(b.length / a.length);
  return slope < 1.4 ? 0 : b.length * (STEPS_PER_SECOND / b.steps) ** (1 / slope);
}

/**
 * Fires longer and longer texts and counts the steps.
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {boolean} loop @returns {Problem | null}
 */
function measure(program, attack, loop) {
  const fixed = attack.prefix.length + attack.suffix.length;
  /** @type {Point[]} */
  const curve = [];
  const fire = (/** @type {number} */ length, /** @type {number} */ limit) => {
    const text = build(attack, length);
    const { steps, stopped } = run(program, text, limit);
    if (!stopped) curve.push({ length: text.length, steps });
    return !stopped;
  };

  // Short texts first. Exponential shows itself within a few dozen characters.
  let exploded = false;
  for (let length = fixed + attack.pump.length; length <= (loop ? 600 : 72) && !exploded; length += attack.pump.length * (length < 100 ? 1 : Math.ceil(length / 20 / attack.pump.length))) exploded = !fire(length, 1_000_000);
  if (loop && exploded && curve.length > 1) {
    const last = curve[curve.length - 1];
    const back = curve[Math.max(0, curve.length - 1 - Math.max(1, Math.ceil(6 / attack.pump.length)))];
    const middle = curve[curve.length >> 1];
    const slope = (/** @type {Point} */ from, /** @type {Point} */ to) => Math.log(to.steps / from.steps) / Math.log(to.length / from.length);
    const factor = (last.steps / back.steps) ** (1 / (last.length - back.length));
    // Polynomial growth is a straight line on logarithmic paper. Exponential growth bends up.
    if (curve.length < 5 || slope(middle, last) > 1.25 * slope(curve[1], middle)) {
      const length = Math.round(last.length + Math.log(STEPS_PER_SECOND / last.steps) / Math.log(factor));
      return { verdict: 'exponential', degree: Infinity, factor, attack, length, spans: [], curve };
    }
  }

  // Then twice as long each time, until the next text would take too many steps.
  for (let length = Math.max(128, 2 * fixed), expected = 0; length < 70_000 && !exploded && expected < 6_000_000; length *= 2) {
    const before = curve[curve.length - 1]?.steps ?? 1;
    exploded = !fire(length, 6_000_000);
    expected = curve[curve.length - 1].steps * Math.min(64, Math.max(2, curve[curve.length - 1].steps / before));
  }
  const last = curve[curve.length - 1];
  const half = curve.findLast((p) => p.length * 1.6 <= last.length) ?? curve[0];
  if (curve.length < 3) return null;
  const degree = Math.log(last.steps / half.steps) / Math.log(last.length / half.length);
  if (degree < 1.6) return null;
  const length = Math.round(last.length * (STEPS_PER_SECOND / last.steps) ** (1 / degree));
  return { verdict: 'polynomial', degree: Math.round(degree), factor: 1, attack, length, spans: [], curve };
}
