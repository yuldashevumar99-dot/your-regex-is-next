import { MAX, NEWLINE, WORD, corners, has, intersect, negate, pick, union } from './charset.js';
import { buildGraph, findEndings, findSuspects, setsAfter } from './graph.js';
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
  const spell = (/** @type {number[]} */ text) => String.fromCodePoint(...text);
  const letters = (/** @type {string} */ text) => (regex.unicode ? Array.from(text, (c) => c.codePointAt(0) ?? 0) : Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)));
  // The graph knows lookarounds, backreferences and \b only roughly. With those, some guessing is needed.
  const { look, word, line } = features(regex.node);
  const { ahead, behind, notBehind } = lookedFor(regex.node);

  // A suspect is only a theory. Give each one a quick try and keep those that really get slower.
  /** @type {{ attack: Attack, score: number, spans: [number, number][], loop: boolean }[]} */
  const real = [];
  const budget = { steps: 50_000_000 };
  for (const { prefix, pump, home, spans, kind } of suspects) {
    if (budget.steps < (real.length ? 40_000_000 : 0)) break; // One way to freeze it is enough.
    const many = (/** @type {Set} */ s) => s.length > 1 || (s.length === 1 && s[0][1] > s[0][0]);
    const near = setsAfter(graph, home);
    const parts = corners([near[0], ...(word ? [WORD] : []), ...(line ? [NEWLINE] : []), ...[...near, ...pump].filter(many), ...near, ...graph.sets]);
    const alphabet = parts.map(pick);
    const last = pick(negate(union(...graph.sets.filter((s) => s.length && s[s.length - 1][1] !== MAX))));
    const starts = prefix ? [''] : ['', last < 0 ? '' : spell([last]), ...notBehind];
    attempt: for (const text of pumps(pump, parts, look || word || line, behind)) for (const start of new Set(prefix ? starts : [...starts, text[text.length - 1]])) {
      const endings = [
        ...findEndings(graph, home, letters(text + text), alphabet).map(spell),
        ...findEndings(graph, null, letters(start + prefix + text + text + text), alphabet).map(spell),
        ...ahead,
        ...(look || word ? ['', ...alphabet.map((c) => spell([c])), ...alphabet.map((c) => spell([alphabet[alphabet.length - 1], c]))] : []),
      ];
      for (const suffix of new Set(endings)) {
        const attack = { prefix: start + prefix, pump: text, suffix };
        const score = tryOut(program, attack, budget);
        if (budget.steps < 0) break attempt;
        if (!score) continue;
        real.push({ attack, score, spans, loop: kind === 'loop' });
        break attempt;
      }
    }
  }
  real.sort((a, b) => a.score - b.score);

  /** @type {Problem | undefined} */
  let worst;
  for (const { attack, score, spans, loop } of real.slice(0, 3)) {
    if (worst && score > worst.length) break; // Sorted, so the others need even more.
    const found = measure(program, foreign(program, shrink(program, attack, score, budget), graph.sets, budget), loop);
    if (found && (!worst || found.length < worst.length)) worst = { ...found, spans };
    if (worst?.verdict === 'exponential') break;
  }
  if (worst) return worst;
  return complete && budget.steps > 0 ? { verdict: 'fine' } : { verdict: 'unknown', reason: 'too big to search completely' };
}

/** @typedef {import('./charset.js').Set} Set */

/**
 * The graph says which characters each step allows, and usually any of them will do. Not always:
 * in /.*[^>]/ only a row of > gets nowhere. So try characters from every corner of the regex.
 * @param {Set[]} steps @param {Set[]} parts @param {boolean} more @param {string[]} behind
 */
function pumps(steps, parts, more, behind) {
  const spell = (/** @type {Set | null} */ part) => steps.map((step) => {
    const c = part ? pick(intersect(step, part)) : -1;
    return String.fromCodePoint(c < 0 ? pick(step) : c);
  }).join('');
  const texts = [...new Set([spell(null), ...parts.map(spell)])].slice(0, 12);
  // \b only opens where a word begins or ends, ^ after a new line, and a lookbehind after its own text. One more character can do that.
  return more ? [...texts, ...texts.slice(0, 4).flatMap((t) => parts.slice(0, 4).map((p) => t + String.fromCodePoint(pick(p)))), ...behind.flatMap((b) => [b + texts[0], b])] : texts;
}

/** Which parts of this regex depend on more than the next character? @param {import('./parse.js').Node} n @returns {{ look: boolean, word: boolean, line: boolean }} */
function features(n) {
  const below = ('node' in n ? [n.node] : n.type === 'seq' ? n.items : n.type === 'alt' ? n.options : []).map(features);
  return {
    look: n.type === 'look' || n.type === 'backref' || below.some((f) => f.look),
    word: (n.type === 'assert' && (n.kind === 'word' || n.kind === 'notword')) || below.some((f) => f.word),
    line: (n.type === 'assert' && n.kind === 'start' && n.multiline) || below.some((f) => f.line),
  };
}

/**
 * Texts that the lookarounds of this regex look for. In a+(?!.*end) the match only fails if the text does end with "end".
 * @param {import('./parse.js').Node} node @returns {{ ahead: string[], behind: string[], notBehind: string[] }}
 */
function lookedFor(node) {
  const found = { ahead: new Set(), behind: new Set(), notBehind: new Set() };
  (function walk(/** @type {import('./parse.js').Node} */ n) {
    if (n.type === 'look') found[!n.behind ? 'ahead' : n.negative ? 'notBehind' : 'behind'].add(shortestText(n.node));
    if ('node' in n) walk(n.node);
    if (n.type === 'seq') n.items.forEach(walk);
    if (n.type === 'alt') n.options.forEach(walk);
  })(node);
  const few = (/** @type {Iterable<string>} */ texts) => [...texts].filter(Boolean).slice(0, 6);
  return { ahead: few(found.ahead), behind: few(found.behind), notBehind: few(found.notBehind) };
}

/** The shortest text this node accepts, more or less. @param {import('./parse.js').Node} n @returns {string} */
function shortestText(n) {
  if (n.type === 'set') return n.set.length ? String.fromCodePoint(pick(n.set)) : '';
  if (n.type === 'seq') return n.items.map(shortestText).join('');
  if (n.type === 'alt') return n.options.map(shortestText).reduce((a, b) => (b.length < a.length ? b : a));
  if (n.type === 'repeat') return shortestText(n.node).repeat(Math.min(n.min, 50));
  return n.type === 'group' ? shortestText(n.node) : '';
}

/** About how many characters this attack needs, or 0 if it doesn't work. @param {ReturnType<typeof compile>} program @param {Attack} attack @param {{ steps: number }} budget */
function tryOut(program, attack, budget) {
  const fixed = attack.prefix.length + attack.suffix.length;
  /** @type {Point[]} */
  const points = [];
  for (const rounds of [6, 12, 24, 48, 96, 192]) {
    const length = fixed + rounds * attack.pump.length;
    if (length > 8000 && points.length > 2) break;
    const { steps, stopped, matched } = run(program, build(attack, length), 400_000);
    budget.steps -= steps;
    if (stopped) return length;
    if (matched && steps < 8 * length) return 0;
    points.push({ length, steps });
    // Twice the text should cost twice as much more. If not, something is growing.
    if (rounds === 24 && steps - points[1].steps < 2.2 * (points[1].steps - points[0].steps)) return 0;
  }
  const [a, b] = points.slice(-2);
  const slope = Math.log(b.steps / a.steps) / Math.log(b.length / a.length);
  return slope < 1.4 ? 0 : b.length * (STEPS_PER_SECOND / b.steps) ** (1 / slope);
}

/**
 * Drops every character that isn't needed. A shorter round fits into the same text more often, and is easier to read.
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {number} score @param {{ steps: number }} budget
 */
function shrink(program, attack, score, budget) {
  for (const part of /** @type {const} */ (['pump', 'suffix', 'prefix'])) {
    for (let i = Array.from(attack[part]).length - 1; i >= 0 && budget.steps > 0; i--) {
      const shorter = { ...attack, [part]: Array.from(attack[part]).filter((_, at) => at !== i).join('') };
      const better = shorter.pump ? tryOut(program, shorter, budget) : 0;
      if (better && better <= score * 1.001) (attack = shorter), (score = better);
    }
  }
  return attack;
}

/**
 * The engine keeps two versions of a regex: one for texts in Latin letters and one for all others. The Latin one
 * knows that nothing in its text can ever match [а-я], so it gives up at once. One foreign letter brings in the other.
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {Set[]} sets @param {{ steps: number }} budget
 */
function foreign(program, attack, sets, budget) {
  const never = union(...sets.filter((s) => s.length && s[0][0] > 0xff));
  if (!never.length || /[^\0-\xff]/.test(attack.prefix + attack.pump + attack.suffix)) return attack;
  const score = tryOut(program, attack, budget);
  const letters = ['ж', 'あ', '…'].sort((a, b) => Number(has(never, a.charCodeAt(0))) - Number(has(never, b.charCodeAt(0))));
  for (const letter of letters) {
    for (const next of [{ ...attack, suffix: letter }, { ...attack, suffix: attack.suffix + letter }, { ...attack, prefix: letter + attack.prefix }]) {
      const still = tryOut(program, next, budget);
      if (still && still <= score * 1.05) return next;
    }
  }
  return attack;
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
  if (exploded && curve.length > 1) {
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
