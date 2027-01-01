import { ANY, NEWLINE, WORD, has, intersect, negate, pick, union } from './charset.js';
import { nullable } from './vm.js';

/** @typedef {import('./parse.js').Node} Node */
/** @typedef {import('./parse.js').Regex} Regex */
/** @typedef {{ to: number, twice: boolean }} Edge  "twice" means there are two different ways to take this step. */
/** @typedef {{ prefix: string, pump: import('./charset.js').Set[], kind: 'loop' | 'pair', home: number, again: boolean, spans: [number, number][] }} Suspect  pump: which characters each step allows. home: the spot where the loop begins again. again: another way round a loop that is in the list already. */

const NOT_WORD = negate(WORD);

/**
 * Turns the regex into a map: which character can come after which, and in how many ways.
 * @param {Regex} regex @param {boolean} [long] Treat long loops like {0,40} as endless ones. @param {number} [cap]
 */
export function buildGraph(regex, long = false, cap = 1500) {
  /** @type {import('./charset.js').Set[]} */ const sets = [];
  /** @type {Map<string, number>} */ const setIds = new Map();
  /** @type {({ set: number, next: number, span: [number, number], rounds: Set<number> } | { ways: number[], gate?: number, onlyFirst?: boolean, only?: import('./charset.js').Set, atEnd?: number, border?: boolean })[]} */ const nodes = [];
  /** @type {number[]} */ const rounds = []; // The loop rounds we are inside of right now.
  /** @type {[number, number][]} */ const outer = []; // The endless loops around this spot, outermost first.
  let gates = 0;
  /** @type {Set<number>} */ const endless = new Set(); // The gates of loops without a maximum.
  /** @type {Map<number, Node>} */ const groupNodes = new Map();
  /** @type {Set<number>} */ const open = new Set();
  let rough = false;
  let characters = 0;

  const add = (/** @type {typeof nodes[number]} */ n) => nodes.push(n) - 1;
  const END = add({ ways: [] });
  const DEAD = add({ ways: [] });

  collect(regex.node);
  /** @param {Node} n */
  function collect(n) {
    if (n.type === 'group') groupNodes.set(n.index, n.node);
    if ('node' in n) collect(n.node);
    if (n.type === 'seq') n.items.forEach(collect);
    if (n.type === 'alt') n.options.forEach(collect);
  }

  // A group that took no part is an empty backreference. So which groups have surely been through when we get there?
  /** @type {Set<Node>} */ const certain = new Set();
  (function walk(/** @type {Node} */ n, /** @type {Set<number>} */ sure) {
    if (n.type === 'backref' && sure.has(n.name ? regex.names.get(n.name) ?? 0 : n.index)) certain.add(n);
    if ('node' in n) walk(n.node, sure);
    if (n.type === 'alt') for (const option of n.options) walk(option, sure);
    if (n.type === 'seq') for (const item of n.items) walk(item, sure), (sure = new Set([...sure, ...captures(item)]));
  })(regex.node, new Set());

  /** @param {Node} n @returns {number} */
  function size(n) {
    if (n.type === 'set') return 1;
    if (n.type === 'seq') return n.items.reduce((s, i) => s + size(i), 0);
    if (n.type === 'alt') return n.options.reduce((s, i) => s + size(i), 0);
    if (n.type === 'repeat') return size(n.node) * Math.max(1, n.max === Infinity ? n.min : n.max);
    return 'node' in n ? size(n.node) : 1;
  }

  const numberOf = (/** @type {import('./charset.js').Set} */ set) => {
    const key = set.join(';');
    let id = setIds.get(key);
    if (id === undefined) setIds.set(key, (id = sets.push(set) - 1));
    return id;
  };

  /** In (?!x)y the y can't be an x, and in (?=ab)y it has to be an a. @param {Extract<Node, { type: 'look' }>} look */
  function allowedNext(look) {
    let inner = look.node;
    if (inner.type === 'backref') inner = groupNodes.get(inner.name ? regex.names.get(inner.name) ?? 0 : inner.index) ?? inner;
    if (look.negative) return inner.type === 'set' ? negate(inner.set) : undefined;
    return nullable(inner) ? undefined : firstOf(inner);
  }

  /** Every character this node can begin with, or undefined if that's hard to say. @param {Node} n @returns {import('./charset.js').Set | undefined} */
  function firstOf(n) {
    if (n.type === 'set') return n.set;
    if (n.type === 'group' || n.type === 'repeat') return firstOf(n.node);
    if (n.type !== 'seq' && n.type !== 'alt') return undefined;
    const parts = [];
    for (const item of n.type === 'seq' ? n.items : n.options) {
      const part = firstOf(item);
      if (!part) return undefined;
      parts.push(part);
      if (n.type === 'seq' && !nullable(item)) break;
    }
    return union(...parts);
  }

  /** Builds n so that it continues at node k. Returns where to enter. @param {Node} n @param {number} k @returns {number} */
  function gen(n, k) {
    switch (n.type) {
      case 'set': {
        if (++characters > cap * 2) rough = true;
        return add({ set: numberOf(n.set), next: k, span: outer[0] ?? [n.from, n.to], rounds: new Set(rounds) });
      }
      case 'seq': return n.items.reduceRight((next, item) => gen(item, next), k);
      case 'alt': return add({ ways: n.options.map((o) => gen(o, k)) });
      case 'group': return gen(n.node, k);
      case 'assert':
        // After $ there is nothing, or with the m flag a new line.
        if (n.kind === 'end') return add({ ways: n.multiline ? [k] : [], only: NEWLINE, atEnd: k });
        if (n.kind === 'start') return n.multiline ? k : add({ ways: [k], onlyFirst: true });
        return add({ ways: [k], border: n.kind === 'word' });
      // A lookahead reads the same text and then throws the result away.
      case 'look': {
        if (!n.behind) return add({ ways: [add({ ways: [k], only: allowedNext(n) }), gen(n.node, DEAD)] });
        // A lookbehind reads the text that led here once more, from right to left. It can give up anywhere, so it can begin anywhere.
        const from = nodes.length;
        const body = gen(n.node, k);
        return add({ ways: [k, body, ...nodes.slice(from).flatMap((inner, i) => ('set' in inner && from + i !== body ? [from + i] : []))] });
      }
      case 'backref': {
        const index = n.name ? regex.names.get(n.name) ?? 0 : n.index;
        const target = groupNodes.get(index);
        if (!target || open.has(index)) return k;
        open.add(index);
        const at = gen(target, k);
        open.delete(index);
        return certain.has(n) ? at : add({ ways: [at, k] });
      }
      case 'repeat': {
        let { min, max } = n;
        if (max === 0) return k;
        const one = size(n.node);
        if (long && isLong(n)) (max = Infinity), (min = Math.min(min, 1));
        if (one * Math.max(min, max === Infinity ? 1 : max) > cap / 4) {
          // Fewer rounds or endless rounds still allow everything the real ones allow, unless a round can be empty.
          if (nullable(n.node)) rough = true;
          if (max !== Infinity && one * max > cap / 4) max = max > 12 ? Infinity : max;
          min = Math.min(min, Math.max(1, Math.floor(cap / 4 / one)));
        }
        let entry = k;
        // JavaScript drops a round that read nothing, so every round ends at a gate.
        const round = (/** @type {number} */ next) => {
          const gate = gates++;
          rounds.push(gate);
          const body = gen(n.node, add({ ways: [next], gate }));
          rounds.pop();
          return body;
        };
        if (max === Infinity) {
          /** @type {{ ways: number[] }} */ const head = { ways: [] };
          const at = add(head);
          outer.push([n.from, n.to]);
          endless.add(gates);
          const body = round(at);
          outer.pop();
          head.ways = [body, k];
          entry = min === 0 ? at : body;
          min = Math.max(0, min - 1);
        } else for (let i = max; i > min; i--) entry = add({ ways: [round(entry), k] });
        for (let i = 0; i < min; i++) entry = gen(n.node, entry);
        return entry;
      }
    }
  }

  const entry = gen(regex.node, END);

  // From here on only the spots that read a character matter. A lookahead can make one spot stricter than the regex says.
  /** @type {Map<string, number>} */ const spots = new Map();
  /** @type {number[]} */ const nodeOf = [];
  /** @type {number[]} */ const label = [];
  /** @type {[number, number][]} */ const spans = [];
  /** @type {Set<number>[]} */ const around = []; // The endless loops this spot is in, as numbers, outermost first.
  /** @type {Edge[][]} */ const edges = [];
  /** @type {number[]} */ const done = []; // Is the regex happy after this spot? 2: yes. 1: if the text ends here. 0: no.
  /** @type {(import('./charset.js').Set | undefined)[]} */ const doneBefore = []; // Or if one of these characters comes next.

  /** @param {number} i @param {import('./charset.js').Set | undefined} only @returns {number} -1 if nothing is allowed here. */
  function spot(i, only) {
    const n = /** @type {{ set: number, span: [number, number], rounds: Set<number> }} */ (nodes[i]);
    const set = only ? intersect(sets[n.set], only) : sets[n.set];
    if (!set.length) return -1;
    const id = only ? numberOf(set) : n.set;
    const key = `${i}:${id}`;
    let at = spots.get(key);
    if (at === undefined) {
      spots.set(key, (at = nodeOf.push(i) - 1));
      label.push(id);
      spans.push(n.span);
      around.push(new Set([...n.rounds].filter((gate) => endless.has(gate))));
      if (at > cap * 2) rough = true;
    }
    return at;
  }

  /** Every way to get from a node to the next character. @param {number} from @param {Set<number>} inside @param {import('./charset.js').Set | null} last What was read before, null at the very start of the text. @returns {{ list: Edge[], end: number, before: import('./charset.js').Set | undefined }} */
  function reach(from, inside, last) {
    /** @type {Map<number, number>} */ const found = new Map();
    const ended = new Set();
    let budget = 4000;
    let end = 0;
    /** @type {import('./charset.js').Set | undefined} */ let before;
    // Was the last character part of a word? Undefined if it can be both.
    const inWord = !last || !intersect(last, WORD).length ? false : !intersect(last, NOT_WORD).length ? true : undefined;
    (function walk(/** @type {number} */ i, /** @type {import('./charset.js').Set | undefined} */ only, /** @type {boolean} */ over) {
      if (i === END && only && !over) before = before ? union(before, only) : only;
      else if (i === END) end = Math.max(end, over ? 1 : 2);
      if (budget-- <= 0) return void (rough = true);
      const n = nodes[i];
      if ('set' in n) {
        const to = over ? -1 : spot(i, only);
        return void (to >= 0 && found.set(to, (found.get(to) ?? 0) + 1));
      }
      if (n.onlyFirst && last) return;
      if (n.atEnd !== undefined) walk(n.atEnd, only, true);
      let limit = n.only;
      if (n.border !== undefined) {
        // \b wants a word character on one side only, \B on both sides or on none.
        if (inWord !== undefined) limit = inWord === n.border ? NOT_WORD : WORD;
        if (!over && inWord !== !n.border) n.ways.forEach((way) => walk(way, only, true));
        if (over && inWord === !n.border) return;
      }
      const allowed = limit && only ? intersect(limit, only) : limit ?? only;
      if (n.gate === undefined) return n.ways.forEach((way) => walk(way, allowed, over));
      if (!inside.has(n.gate) || ended.has(n.gate)) return;
      ended.add(n.gate);
      n.ways.forEach((way) => walk(way, allowed, over));
      ended.delete(n.gate);
    })(from, undefined, false);
    return { list: [...found].map(([to, count]) => ({ to, twice: count > 1 })), end, before };
  }

  let start = reach(entry, new Set(), null).list;
  const again = reach(entry, new Set(), ANY);
  for (let i = 0; i < nodeOf.length && i <= cap * 2; i++) {
    const n = /** @type {{ next: number, rounds: Set<number> }} */ (nodes[nodeOf[i]]);
    const { list, end, before } = reach(n.next, n.rounds, sets[label[i]]);
    edges[i] = list;
    done[i] = end;
    doneBefore[i] = before;
  }
  for (let i = edges.length; i < nodeOf.length; i++) (edges[i] = []), (done[i] = 0);

  // Without ^ the engine tries again from every character. That is a loop too, just an invisible one.
  let search = -1;
  if (!regex.flags.includes('y') && !anchored(regex.node)) {
    search = label.length;
    label.push(numberOf(ANY));
    spans.push([0, 0]);
    around.push(new Set());
    edges.push([{ to: search, twice: false }, ...again.list]);
    done.push(again.end);
    doneBefore[search] = again.before;
    start = [{ to: search, twice: false }, ...start];
  }
  return { sets, label, spans, around, edges, done, doneBefore, start, search, rough };
}

/** The groups that have a text once this node has matched. @param {Node} n @returns {number[]} */
function captures(n) {
  if (n.type === 'group') return [n.index, ...captures(n.node)];
  if (n.type === 'seq') return n.items.flatMap(captures);
  if (n.type === 'alt') return n.options.map(captures).reduce((a, b) => a.filter((index) => b.includes(index)));
  if (n.type === 'repeat') return n.min > 0 ? captures(n.node) : [];
  return n.type === 'look' && !n.negative ? captures(n.node) : [];
}

/** A loop with a maximum that is too far away to help. @param {Node} n @returns {boolean} */
export const isLong = (n) => n.type === 'repeat' && n.max !== Infinity && n.max >= 12 && n.node.type !== 'set';

/** Does every match have to begin at the start of the text? @param {Node} n @returns {boolean} */
function anchored(n) {
  if (n.type === 'assert') return n.kind === 'start' && !n.multiline;
  if (n.type === 'group') return anchored(n.node);
  if (n.type === 'alt') return n.options.every(anchored);
  if (n.type === 'repeat') return n.min > 0 && anchored(n.node);
  if (n.type === 'seq') {
    for (const item of n.items) {
      if (anchored(item)) return true;
      if (item.type !== 'look' && item.type !== 'assert') return false;
    }
  }
  return false;
}

/**
 * Looks for the two shapes that make a backtracking engine slow.
 *
 * loop: inside one loop, the same text can be read in two ways. Every round doubles the work.
 * pair: two loops in a row can share the same text, so the engine tries every place to split it.
 *
 * @param {ReturnType<typeof buildGraph>} graph @param {boolean} [pairs] Look for both, or only for loops? @param {number} [budget] How much work to spend.
 * @returns {{ suspects: Suspect[], complete: boolean }}
 */
export function findSuspects(graph, pairs = true, budget = 3_000_000) {
  const { sets, label, spans, around, edges, start, search } = graph;
  const count = label.length;
  let work = budget;
  let skipped = false;
  /** @type {Suspect[]} */ const suspects = [];

  /** The characters two positions both accept. @type {Map<number, import('./charset.js').Set>} */
  const shared = new Map();
  const common = (/** @type {number} */ a, /** @type {number} */ b) => {
    const [x, y] = label[a] < label[b] ? [label[a], label[b]] : [label[b], label[a]];
    const key = x * sets.length + y;
    let set = shared.get(key);
    if (!set) shared.set(key, (set = x === y ? sets[x] : intersect(sets[x], sets[y])));
    return set;
  };

  const { component, members } = components(edges);
  const loops = members.map((list, id) => ({ id, list })).filter(({ list }) => list.length > 1 || edges[list[0]].some((e) => e.to === list[0]));
  const inside = edges.map((list, from) => list.filter((e) => component[e.to] === component[from]));

  for (const { list } of loops) {
    if (list[0] === search) continue;
    // Walk the loop with two fingers. If they part and meet again at home, there are two ways round.
    // A big loop can hold smaller ones. One of them may get stuck where the big one never does, so each gets its own walk.
    const before = work;
    const inner = list.length > 1 ? [...new Set(list.flatMap((at) => [...around[at]]))].slice(0, 12) : [];
    for (const [i, loop] of [-1, ...inner].entries()) {
      const homes = loop < 0 ? list : list.filter((at) => around[at].has(loop));
      if (loop >= 0 && homes.length === list.length) continue;
      if (i) work = Math.min(before, 200_000);
      /** @type {{ home: number, pump: import('./charset.js').Set[] } | null} */ let best = null;
      for (const home of homes.slice(0, 6)) {
        /** @type {import('./charset.js').Set[] | undefined} */ const pump = twoWays(home, best ? best.pump.length : Infinity, loop)?.[0];
        if (pump === undefined || work <= 0) break;
        if (pump.length) best = { home, pump };
      }
      if (i) {
        if (work <= 0) skipped = true;
        work = before;
      } else if (!best) break; // If the big loop has only one way round, so do the small ones.
      const prefix = best && shortest(best.home);
      if (!best || prefix === null) continue;
      const left = work;
      work = Math.min(work, 100_000);
      const { home, pump: first } = best;
      const ways = twoWays(home, first.length + 6, loop, 8);
      for (const [i, pump] of (ways?.[0].length ? ways : [first]).entries()) suspects.push({ kind: 'loop', prefix, pump, home, again: i > 0, spans: [spans[home]] });
      work = left;
    }
  }

  /**
   * @param {number} home @param {number} longest @param {number} loop Stay inside this loop. @param {number} [want] How many ways. They all come home from a different spot.
   * @returns {import('./charset.js').Set[][] | null} The shortest first. An empty one if there is nothing shorter, null if there is none at all.
   */
  function twoWays(home, longest, loop, want = 1) {
    /** @type {import('./charset.js').Set[][]} */ const ways = [];
    /** @type {Map<number, { from: number, set: import('./charset.js').Set }>} */ const seen = new Map();
    const key = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ split) => (a * count + b) * 2 + split;
    const goal = key(home, home, 1);
    let queue = [key(home, home, 0)];
    seen.set(queue[0], { from: -1, set: [] });
    for (let length = 1; queue.length; length++) {
      if (length >= longest) return ways.length ? ways : [[]];
      const next = [];
      for (const state of queue) {
        const split = state % 2;
        const a = Math.floor(state / 2 / count);
        const b = Math.floor(state / 2) % count;
        for (const x of inside[a]) for (const y of inside[b]) {
          if (--work <= 0) return ways.length ? ways : [[]];
          if (loop >= 0 && !(around[x.to].has(loop) && around[y.to].has(loop))) continue;
          const set = common(x.to, y.to);
          if (!set.length) continue;
          const to = key(x.to, y.to, split || x.to !== y.to || (a === b && x.twice) ? 1 : 0);
          if (to === goal) {
            if (ways.push([...trace(seen, state), set]) >= want) return ways;
            continue;
          }
          if (seen.has(to)) continue;
          seen.set(to, { from: state, set });
          next.push(to);
        }
      }
      queue = next;
    }
    return ways.length ? ways : null;
  }

  // Three fingers: one stays in the first loop, one stays in the second, one moves across.
  // A big loop can hold smaller ones, and not all of them get stuck. So try a few, and those that repeat one character first.
  const reachable = closure(loops.map((l) => l.id));
  /** @type {Set<string>} */ const solved = new Set();
  const stays = (/** @type {number} */ at, /** @type {number | undefined} */ loop) => loop === undefined || around[at].has(loop);
  const repeats = edges.map((list, from) => (list.some((e) => e.to === from) ? 0 : 1));
  const simpleFirst = (/** @type {number[]} */ list) => [...list].sort((a, b) => repeats[a] - repeats[b]);
  const innermost = around.map((all) => [...all].pop());
  // First both fingers have to stay in their smallest loop. If that leads nowhere, they may take any way home.
  for (const strict of pairs ? [true, false] : []) for (const first of loops) for (const second of loops) {
    if (!strict && solved.has(`${first.id}>${second.id}`)) continue;
    const same = first.id === second.id;
    if (!same && !reachable.get(first.id)?.has(second.id)) continue;
    let tries = 0;
    /** @type {Set<string>} */ const hits = new Set();
    pair: for (const p of simpleFirst(first.list)) for (const q of simpleFirst(second.list)) {
      // Two loops inside a bigger one. The bigger one may end well, but its last round still gets stuck.
      if (same && (p === q || repeats[p] || repeats[q])) continue;
      if (++tries > 36 || hits.size > 3 || work <= 0) break pair;
      const key = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c) => (a * count + b) * count + c;
      const goal = key(p, q, q);
      /** @type {Map<number, { from: number, set: import('./charset.js').Set }>} */ const seen = new Map();
      let queue = [key(p, p, q)];
      seen.set(queue[0], { from: -1, set: [] });
      let local = 60_000;
      hunt: while (queue.length) {
        const next = [];
        for (const state of queue) {
          const c = state % count;
          const b = Math.floor(state / count) % count;
          const a = Math.floor(state / count / count);
          for (const x of inside[a]) for (const z of inside[c]) {
            if (strict && !(stays(x.to, innermost[p]) && stays(z.to, innermost[q]))) continue;
            if (!common(x.to, z.to).length) continue;
            for (const y of edges[b]) {
              if (--work <= 0 || --local <= 0) break hunt;
              if (component[y.to] !== second.id && !reachable.get(component[y.to])?.has(second.id) && !leadsTo(y.to, second.id)) continue;
              const set = commonOfThree(x.to, y.to, z.to);
              if (!set.length) continue;
              const to = key(x.to, y.to, z.to);
              if (seen.has(to)) continue;
              seen.set(to, { from: state, set });
              if (to === goal) break hunt;
              next.push(to);
            }
          }
        }
        queue = next;
      }
      if (!seen.has(goal)) continue;
      const prefix = p === search ? '' : shortest(p);
      const pump = trace(seen, goal);
      const name = prefix + pump.map((s) => s.join()).join('/');
      if (prefix === null || hits.has(name)) continue;
      hits.add(name);
      solved.add(`${first.id}>${second.id}`);
      suspects.push({ kind: 'pair', prefix, pump, home: q, again: false, spans: first.id === component[search] ? [spans[q]] : [spans[p], spans[q]] });
    }
  }
  return { suspects, complete: work > 0 && !skipped && !graph.rough };

  /** @param {number} a @param {number} b @param {number} c */
  function commonOfThree(a, b, c) {
    if (label[a] === label[b]) return common(b, c);
    if (label[b] === label[c]) return common(a, b);
    if (label[a] === label[c]) return common(a, b);
    const key = -1 - ((label[a] * sets.length + label[b]) * sets.length + label[c]);
    let set = shared.get(key);
    if (!set) shared.set(key, (set = intersect(common(a, b), sets[label[c]])));
    return set;
  }

  /** @param {Map<number, { from: number, set: import('./charset.js').Set }>} seen @param {number} state */
  function trace(seen, state) {
    const steps = [];
    for (let s = seen.get(state); s && s.from >= 0; s = seen.get(s.from)) steps.unshift(s.set);
    return steps;
  }

  /** The shortest text that gets you from the start to this position. @param {number} goal */
  function shortest(goal) {
    /** @type {Map<number, { from: number, set: import('./charset.js').Set }>} */ const seen = new Map();
    let queue = [];
    for (const e of start) if (!seen.has(e.to) && e.to !== search) seen.set(e.to, { from: -2, set: sets[label[e.to]] }), queue.push(e.to);
    while (queue.length && !seen.has(goal)) {
      const next = [];
      for (const s of queue) for (const e of edges[s]) if (!seen.has(e.to)) seen.set(e.to, { from: s, set: sets[label[e.to]] }), next.push(e.to);
      queue = next;
    }
    if (!seen.has(goal)) return null;
    let text = '';
    for (let s = seen.get(goal); s; s = seen.get(s.from)) text = String.fromCodePoint(pick(s.set)) + text;
    return text;
  }

  /** @param {number[]} ids Which loops can be reached from which. */
  function closure(ids) {
    /** @type {Map<number, Set<number>>} */ const out = new Map();
    for (const id of ids) {
      const seen = new Set(members[id]);
      const stack = [...members[id]];
      while (stack.length) for (const e of edges[/** @type {number} */ (stack.pop())]) if (!seen.has(e.to)) seen.add(e.to), stack.push(e.to);
      out.set(id, new Set([...seen].map((p) => component[p])));
    }
    return out;
  }

  /** @param {number} from @param {number} id */
  function leadsTo(from, id) {
    const key = `${from}>${id}`;
    const known = routes.get(key);
    if (known !== undefined) return known;
    const seen = new Set([from]);
    const stack = [from];
    let yes = false;
    while (stack.length && !yes) for (const e of edges[/** @type {number} */ (stack.pop())]) {
      if (component[e.to] === id) yes = true;
      else if (!seen.has(e.to)) seen.add(e.to), stack.push(e.to);
    }
    routes.set(key, yes);
    return yes;
  }
}

/** The sets of the next few spots after this one, nearest first. @param {ReturnType<typeof buildGraph>} graph @param {number} home */
export function setsAfter({ sets, label, edges }, home) {
  const seen = new Set([home]);
  for (const at of seen) {
    if (seen.size > 40) break;
    for (const e of edges[at]) seen.add(e.to);
  }
  return [...new Set([...seen].map((at) => label[at]))].map((id) => sets[id]);
}

/**
 * A loop only gets stuck if the match fails in the end. This finds endings that make it fail,
 * by following every way through the regex at the same time.
 * @param {ReturnType<typeof buildGraph>} graph
 * @param {number | null} home Where to begin: at one spot, or with null at the start of the regex.
 * @param {number[]} text The characters before the ending. @param {number[]} letters What to build the ending from.
 * @returns {number[][]} The shortest ones first. Empty if this regex can't fail any more.
 */
export function findEndings({ sets, label, edges, done, doneBefore, start }, home, text, letters) {
  /** @param {Iterable<Edge>} ways @param {number} c @param {Set<number>} into */
  const walk = (ways, c, into) => {
    for (const { to } of ways) if (!into.has(to) && has(sets[label[to]], c)) into.add(to);
  };
  const step = (/** @type {Set<number>} */ from, /** @type {number} */ c) => {
    /** @type {Set<number>} */ const into = new Set();
    for (const at of from) walk(edges[at], c, into);
    return into;
  };
  /** @type {Set<number>} */ let now = new Set(home === null ? [] : [home]);
  text.forEach((c, i) => {
    if (i || home !== null) now = step(now, c);
    else walk(start, c, now);
  });

  /** @type {number[][]} */ const found = [];
  const seen = new Set();
  let queue = [{ now, ending: /** @type {number[]} */ ([]) }];
  for (let work = 0; queue.length && found.length < 5; ) {
    const next = [];
    for (const { now, ending } of queue) {
      const end = Math.max(0, ...[...now].map((at) => done[at]));
      if (end === 2) continue; // It has matched already, whatever comes next.
      if (end === 0) found.push(ending);
      if (!now.size || ending.length > 4) continue;
      for (const c of letters) {
        if ((work += now.size) > 20_000) return found;
        if ([...now].some((at) => has(doneBefore[at] ?? [], c))) continue;
        const then = step(now, c);
        const key = [...then].sort((a, b) => a - b).join();
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ now: then, ending: [...ending, c] });
      }
    }
    queue = next;
  }
  return found;
}

/** @type {Map<string, boolean>} */
let routes = new Map();

/** Tarjan's algorithm, without recursion. @param {Edge[][]} edges */
function components(edges) {
  routes = new Map();
  const n = edges.length;
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const component = new Int32Array(n).fill(-1);
  /** @type {number[][]} */ const members = [];
  /** @type {number[]} */ const stack = [];
  let counter = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] >= 0) continue;
    const calls = [[root, 0]];
    while (calls.length) {
      const call = calls[calls.length - 1];
      const v = call[0];
      if (call[1] === 0) (index[v] = low[v] = counter++), stack.push(v);
      if (call[1] < edges[v].length) {
        const w = edges[v][call[1]++].to;
        if (index[w] < 0) calls.push([w, 0]);
        else if (component[w] < 0) low[v] = Math.min(low[v], index[w]);
        continue;
      }
      if (low[v] === index[v]) {
        /** @type {number[]} */ const list = [];
        let w;
        do {
          w = /** @type {number} */ (stack.pop());
          component[w] = members.length;
          list.push(w);
        } while (w !== v);
        members.push(list.reverse());
      }
      calls.pop();
      if (calls.length) {
        const parent = calls[calls.length - 1][0];
        low[parent] = Math.min(low[parent], low[v]);
      }
    }
  }
  return { component, members };
}
