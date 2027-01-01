import { MAX, NEWLINE, WORD, corners, has, intersect, negate, pick, union } from './charset.js';
import { buildGraph, findEndings, findSuspects, isLong, setsAfter } from './graph.js';
import { Unsupported, parse } from './parse.js';
import { compile, run } from './vm.js';

/** What V8 gets through on the computer I measured 1,600 regexes on. Only used until a real run gives a real number. */
const STEPS_PER_SECOND = 4_000_000_000;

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
  const program = compile(regex);
  const graph = buildGraph(regex);
  const { suspects, complete } = findSuspects(graph);
  const budget = { steps: 60_000_000 };
  // Only a loop that can be read in two ways is exponential. A long row of loops just looks like it for a while.
  const growth = suspects.some((s) => s.kind === 'loop') || !complete ? 'any' : 'polynomial';
  let worst = attackAll(regex, program, graph, suspects.filter((s) => !s.again), budget, growth);

  // The shortest way round a loop may be one that ends well. Then a longer one can still get stuck.
  const others = suspects.filter((s) => s.again);
  if (worst?.verdict !== 'exponential' && others.length) worst = attackAll(regex, program, graph, others, { steps: 15_000_000 }, 'exponential') ?? worst;

  // A loop like {0,40} does come to an end, but often too late.
  const long = everyNode(regex.node).filter(isLong);
  const short = worst?.verdict === 'exponential' ? worst.length : Infinity;
  if (short > 60 && long.length) {
    const endless = buildGraph(regex, true);
    const found = attackAll(regex, program, endless, findSuspects(endless, false).suspects, { steps: 15_000_000 }, 'exponential');
    const lasts = found && (found.length - found.attack.prefix.length) / found.attack.pump.length <= Math.max(...long.map(mostRounds));
    if (lasts && found.length < short) worst = found;
  }
  if (worst) return worst;
  return complete && budget.steps > 0 ? { verdict: 'fine' } : { verdict: 'unknown', reason: 'too big to search completely' };
}

/**
 * A suspect is only a theory. This gives each one a quick try and returns the worst of those that really get slower.
 * @param {import('./parse.js').Regex} regex @param {ReturnType<typeof compile>} program @param {ReturnType<typeof buildGraph>} graph
 * @param {import('./graph.js').Suspect[]} suspects @param {{ steps: number }} budget @param {'any' | 'exponential' | 'polynomial'} growth What to look for.
 * @returns {Problem | undefined}
 */
function attackAll(regex, program, graph, suspects, budget, growth) {
  const spell = (/** @type {number[]} */ text) => String.fromCodePoint(...text);
  const letters = (/** @type {string} */ text) => (regex.unicode ? Array.from(text, (c) => c.codePointAt(0) ?? 0) : Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)));
  // The graph knows lookarounds, backreferences and \b only roughly. With those, some guessing is needed.
  const nodes = everyNode(regex.node);
  const look = nodes.some((n) => n.type === 'look' || n.type === 'backref');
  const word = nodes.some((n) => n.type === 'assert' && (n.kind === 'word' || n.kind === 'notword'));
  const line = nodes.some((n) => n.type === 'assert' && n.kind === 'start' && n.multiline);
  const ends = Math.max(0, ...nodes.map((n) => (n.type === 'repeat' && n.max !== Infinity ? n.max : 0)));
  const { ahead, behind, notBehind } = lookedFor(regex.node);

  /** @type {(Try & { attack: Attack, spans: [number, number][] })[]} */
  const real = [];
  const enough = budget.steps - 10_000_000; // One way to freeze it is enough.
  for (const { prefix, pump, home, spans } of suspects) {
    if (budget.steps < (real.length ? enough : 0)) break;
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
        const result = tryOut(program, attack, budget);
        if (budget.steps < 0) break attempt;
        if (!result || (growth === 'exponential' && !result.wild)) continue;
        real.push({ ...result, attack, spans });
        break attempt;
      }
    }
  }
  real.sort((a, b) => Number(b.wild) - Number(a.wild) || a.length - b.length);

  /** @type {Problem | undefined} */
  let worst;
  for (const { attack, length, wild, spans } of real.slice(0, 3)) {
    if (worst && !wild && length > worst.length) break; // Sorted, so the others need even more.
    const small = foreign(program, shrink(program, attack, length, budget), graph.sets, budget);
    const found = measure(program, { ...small, pump: root(small.pump) }, ends, growth !== 'polynomial');
    if (!found || (growth === 'exponential' && found.verdict !== 'exponential')) continue;
    if (!worst || found.verdict === 'exponential' || found.length < worst.length) worst = { ...found, spans };
    if (found.verdict === 'exponential') break;
  }
  return worst;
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

/** @typedef {import('./parse.js').Node} Node */

/** @param {Node} n @returns {Node[]} */
const inside = (n) => ('node' in n ? [n.node] : n.type === 'seq' ? n.items : n.type === 'alt' ? n.options : []);

/** @param {Node} n @returns {Node[]} */
const everyNode = (n) => [n, ...inside(n).flatMap(everyNode)];

/** How many rounds this loop and the loops inside it can make, all together. @param {Node} n @returns {number} */
const mostRounds = (n) => (n.type === 'repeat' ? n.max : 1) * Math.max(1, ...inside(n).map(mostRounds));

/** "abab" is "ab" twice, so "ab" makes the same texts in smaller steps. @param {string} text */
function root(text) {
  for (let n = 1; n <= text.length / 2; n++) if (text.length % n === 0 && text.slice(0, n).repeat(text.length / n) === text) return text.slice(0, n);
  return text;
}

/**
 * Texts that the lookarounds of this regex look for. In a+(?!.*end) the match only fails if the text does end with "end".
 * @param {Node} node @returns {{ ahead: string[], behind: string[], notBehind: string[] }}
 */
function lookedFor(node) {
  const found = { ahead: new Set(), behind: new Set(), notBehind: new Set() };
  for (const n of everyNode(node)) if (n.type === 'look') found[!n.behind ? 'ahead' : n.negative ? 'notBehind' : 'behind'].add(shortestText(n.node));
  const few = (/** @type {Iterable<string>} */ texts) => [...texts].filter(Boolean).slice(0, 6);
  return { ahead: few(found.ahead), behind: few(found.behind), notBehind: few(found.notBehind) };
}

/** The shortest text this node accepts, more or less. @param {Node} n @returns {string} */
function shortestText(n) {
  if (n.type === 'set') return n.set.length ? String.fromCodePoint(pick(n.set)) : '';
  if (n.type === 'seq') return n.items.map(shortestText).join('');
  if (n.type === 'alt') return n.options.map(shortestText).reduce((a, b) => (b.length < a.length ? b : a));
  if (n.type === 'repeat') return shortestText(n.node).repeat(Math.min(n.min, 50));
  return n.type === 'group' ? shortestText(n.node) : '';
}

/** How steep is the growth between two points? 2: twice the text is four times the work. @param {Point} from @param {Point} to @param {number} times How much more text. */
const steepness = (from, to, times) => Math.log(to.steps / from.steps) / Math.log(times);

/**
 * @typedef {{ length: number, wild: boolean }} Try  About how many characters it needs, and whether it looks exponential.
 *
 * Six characters, twelve, twenty-four: does it get slow?
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {{ steps: number }} budget @returns {Try | null}
 */
function tryOut(program, attack, budget) {
  const fixed = attack.prefix.length + attack.suffix.length;
  const fire = (/** @type {number} */ length) => {
    const result = run(program, build(attack, length), 400_000);
    budget.steps -= result.steps;
    return result;
  };
  /** @type {Point[]} */
  const points = [];
  let stuck = false;
  let grows = false;
  let rounds = Math.max(1, Math.round(6 / attack.pump.length));
  for (; rounds <= 192; rounds *= 2) {
    const length = fixed + rounds * attack.pump.length;
    if (length > 8000 && grows) break;
    const { steps, stopped, matched } = fire(length);
    stuck = stopped;
    if (stopped) break;
    if (matched && rounds >= 6 && steps < 8 * length) return null;
    points.push({ length, steps });
    // Twice the text should cost twice as much more. If not, something is growing.
    if (rounds >= 24 && !grows) {
      const [first, second] = points.slice(-3);
      if (steps - second.steps < 2.2 * (second.steps - first.steps)) return null;
      grows = true;
    }
  }
  const last = points[points.length - 1];
  if (!last) return { length: fixed + rounds * attack.pump.length, wild: true };
  const before = points[points.length - 2] ?? last;
  const now = steepness(before, last, 2);
  if (stuck && (points.length < 3 || now - steepness(points[points.length - 3], before, 2) > 0.8)) {
    // That looks exponential. Two more rounds show how fast it grows.
    const more = Math.max(1.01, fire(last.length + 2 * attack.pump.length).steps / last.steps);
    return { length: last.length + (2 * attack.pump.length * Math.log(STEPS_PER_SECOND / last.steps)) / Math.log(more), wild: true };
  }
  // Short texts hide slow growth. But a text that took all the steps it could get deserves a closer look.
  if (now < 1.4 && !stuck) return null;
  return { length: last.length * (STEPS_PER_SECOND / last.steps) ** (1 / Math.max(now, 1.4)), wild: false };
}

/**
 * Drops every character that isn't needed. A shorter round fits into the same text more often, and is easier to read.
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {number} length @param {{ steps: number }} budget
 */
function shrink(program, attack, length, budget) {
  for (const part of /** @type {const} */ (['pump', 'suffix', 'prefix'])) {
    if (part === 'pump' && root(attack.pump) !== attack.pump) continue; // That one gets a lot shorter later.
    for (let i = Array.from(attack[part]).length - 1; i >= 0 && budget.steps > 0; i--) {
      const shorter = { ...attack, [part]: Array.from(attack[part]).filter((_, at) => at !== i).join('') };
      const result = shorter.pump ? tryOut(program, shorter, budget) : null;
      if (result && result.length <= length * 1.001) (attack = shorter), ({ length } = result);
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
  const length = tryOut(program, attack, budget)?.length ?? 0;
  const letters = ['ж', 'あ', '…'].sort((a, b) => Number(has(never, a.charCodeAt(0))) - Number(has(never, b.charCodeAt(0))));
  for (const letter of letters) {
    for (const next of [{ ...attack, suffix: letter }, { ...attack, suffix: attack.suffix + letter }, { ...attack, prefix: letter + attack.prefix }]) {
      const result = tryOut(program, next, budget);
      if (result && result.length <= length * 1.05) return next;
    }
  }
  return attack;
}

/**
 * Fires longer and longer texts and counts the steps.
 * @param {ReturnType<typeof compile>} program @param {Attack} attack @param {number} ends The longest loop that ends: 1000 for {0,1000}.
 * @param {boolean} explosive Can this regex be exponential at all?
 * @returns {Problem | null}
 */
function measure(program, attack, ends, explosive) {
  const fixed = attack.prefix.length + attack.suffix.length;
  /** @type {(Point & { rounds: number })[]} */
  const curve = [];
  let rounds = 1;
  let next = 0; // About how many steps the next text will take.
  const climb = (/** @type {number} */ limit) => {
    for (; fixed + rounds * attack.pump.length < 70_000 && next < limit; rounds = Math.max(rounds + 1, Math.floor(rounds * (rounds < 20 ? 1.25 : 1.5)))) {
      const text = build(attack, fixed + rounds * attack.pump.length);
      const { steps, stopped } = run(program, text, limit);
      if (stopped) break;
      next = curve.length > 8 ? steps * (steps / curve[curve.length - 1].steps) : steps;
      curve.push({ rounds, length: text.length, steps });
    }
  };

  // Twice the text: how steep is the growth now, and how steep was it before? For polynomial growth that stays the same: 2, 2, 2.
  // For exponential growth it doubles as well: 2, 4, 8.
  const look = () => {
    const upTo = (/** @type {number} */ most) => curve.findLast((p) => p.rounds <= most) ?? curve[0];
    const last = curve[curve.length - 1];
    const half = upTo(Math.ceil(last.rounds / 2));
    const quarter = upTo(Math.max(1, Math.floor(half.rounds / 2)));
    const now = steepness(half, last, last.rounds / half.rounds);
    return { last, back: upTo(last.rounds - 2), now, bend: now - steepness(quarter, half, half.rounds / quarter.rounds) };
  };
  climb(3_000_000);
  if (curve.length < 3) return null;
  let { last, back, now, bend } = look();
  const explodes = explosive && bend > 1;
  if (!explodes && (ends > 50 || now > 3.3)) {
    // These texts were too short to get past the end of the loop, or to say how steep it is. Look further.
    climb(now > 3.3 ? 30_000_000 : Math.min(30_000_000, 20 * ends ** 2));
    ({ last, back, now, bend } = look());
  }

  if (explodes) {
    const factor = (last.steps / back.steps) ** (1 / (last.length - back.length));
    const length = Math.round(last.length + Math.log(STEPS_PER_SECOND / last.steps) / Math.log(factor));
    return { verdict: 'exponential', degree: Infinity, factor, attack, length, spans: [], curve };
  }
  // Short texts still hide a part of the growth, and the bend says how much.
  const degree = now + Math.max(0, bend);
  if (degree < 1.6) return null;
  const length = Math.round(last.length * (STEPS_PER_SECOND / last.steps) ** (1 / degree));
  return { verdict: 'polynomial', degree: Math.round(degree), factor: 1, attack, length, spans: [], curve };
}
