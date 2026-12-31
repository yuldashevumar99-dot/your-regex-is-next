import { ANY, intersect, negate, pick } from './charset.js';

/** @typedef {import('./parse.js').Node} Node */
/** @typedef {import('./parse.js').Regex} Regex */
/** @typedef {{ to: number, twice: boolean }} Edge  "twice" means there are two different ways to take this step. */
/** @typedef {{ prefix: string, pump: import('./charset.js').Set[], kind: 'loop' | 'pair', spans: [number, number][] }} Suspect  pump: which characters each step allows. */

/** Turns the regex into a map: which character can come after which, and in how many ways. @param {Regex} regex @param {number} cap */
export function buildGraph(regex, cap = 1500) {
  /** @type {import('./charset.js').Set[]} */ const sets = [];
  /** @type {Map<string, number>} */ const setIds = new Map();
  /** @type {({ set: number, next: number, span: [number, number], rounds: Set<number> } | { ways: number[], gate?: number, onlyFirst?: boolean })[]} */ const nodes = [];
  /** @type {number[]} */ const rounds = []; // The loop rounds we are inside of right now.
  /** @type {[number, number][]} */ const around = []; // The endless loops around this spot, outermost first.
  let gates = 0;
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

  /** @param {Node} n @returns {number} */
  function size(n) {
    if (n.type === 'set') return 1;
    if (n.type === 'seq') return n.items.reduce((s, i) => s + size(i), 0);
    if (n.type === 'alt') return n.options.reduce((s, i) => s + size(i), 0);
    if (n.type === 'repeat') return size(n.node) * Math.max(1, n.max === Infinity ? n.min : n.max);
    return 'node' in n ? size(n.node) : 1;
  }

  /** In (?!x)y the y can't be an x. @param {Node | undefined} before @param {Node} n @returns {Node} */
  function narrowed(before, n) {
    if (n.type !== 'set' || before?.type !== 'look' || before.behind) return n;
    let one = before.node;
    if (one.type === 'backref') one = groupNodes.get(one.name ? regex.names.get(one.name) ?? 0 : one.index) ?? one;
    if (one.type !== 'set') return n;
    const set = intersect(n.set, before.negative ? negate(one.set) : one.set);
    return set.length ? { ...n, set } : n;
  }

  /** Builds n so that it continues at node k. Returns where to enter. @param {Node} n @param {number} k @returns {number} */
  function gen(n, k) {
    switch (n.type) {
      case 'set': {
        const key = n.set.join(';');
        let id = setIds.get(key);
        if (id === undefined) setIds.set(key, (id = sets.push(n.set) - 1));
        if (++characters > cap * 2) rough = true;
        return add({ set: id, next: k, span: around[0] ?? [n.from, n.to], rounds: new Set(rounds) });
      }
      case 'seq': return n.items.reduceRight((next, item, i) => gen(narrowed(n.items[i - 1], item), next), k);
      case 'alt': return add({ ways: n.options.map((o) => gen(o, k)) });
      case 'group': return gen(n.node, k);
      case 'assert':
        if (n.multiline || (n.kind !== 'start' && n.kind !== 'end')) return k;
        // Nothing comes before ^ and nothing comes after $.
        return n.kind === 'end' ? DEAD : add({ ways: [k], onlyFirst: true });
      // A lookahead reads the same text and then throws the result away.
      case 'look': return n.behind ? k : add({ ways: [k, gen(n.node, DEAD)] });
      case 'backref': {
        const index = n.name ? regex.names.get(n.name) ?? 0 : n.index;
        const target = groupNodes.get(index);
        if (!target || open.has(index)) return k;
        open.add(index);
        const at = gen(target, k);
        open.delete(index);
        return at;
      }
      case 'repeat': {
        let { min, max } = n;
        if (max === 0) return k;
        const one = size(n.node);
        if (one * Math.max(min, max === Infinity ? 1 : max) > cap / 4) {
          rough = true;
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
          around.push([n.from, n.to]);
          const body = round(at);
          around.pop();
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

  // From here on only the nodes that read a character matter.
  /** @type {number[]} */ const position = [];
  /** @type {number[]} */ const nodeOf = [];
  nodes.forEach((n, i) => { if ('set' in n) (position[i] = nodeOf.length), nodeOf.push(i); });

  /** Every way to get from a node to the next character. @param {number} from @param {Set<number>} inside @param {boolean} [first] Is this the very start of the text? @returns {Edge[]} */
  function reach(from, inside, first = false) {
    /** @type {Map<number, number>} */ const found = new Map();
    const ended = new Set();
    let budget = 4000;
    (function walk(/** @type {number} */ i) {
      if (budget-- <= 0) return void (rough = true);
      const n = nodes[i];
      if ('set' in n) return void found.set(position[i], (found.get(position[i]) ?? 0) + 1);
      if (n.onlyFirst && !first) return;
      if (n.gate === undefined) return n.ways.forEach(walk);
      if (!inside.has(n.gate) || ended.has(n.gate)) return;
      ended.add(n.gate);
      n.ways.forEach(walk);
      ended.delete(n.gate);
    })(from);
    return [...found].map(([to, count]) => ({ to, twice: count > 1 }));
  }

  const label = nodeOf.map((i) => /** @type {{ set: number }} */ (nodes[i]).set);
  const spans = nodeOf.map((i) => /** @type {{ span: [number, number] }} */ (nodes[i]).span);
  const edges = nodeOf.map((i) => {
    const n = /** @type {{ next: number, rounds: Set<number> }} */ (nodes[i]);
    return reach(n.next, n.rounds);
  });
  let start = reach(entry, new Set(), true);

  // Without ^ the engine tries again from every character. That is a loop too, just an invisible one.
  let search = -1;
  if (!regex.flags.includes('y') && !anchored(regex.node)) {
    search = label.length;
    label.push(sets.push(ANY) - 1);
    spans.push([0, 0]);
    edges.push([{ to: search, twice: false }, ...reach(entry, new Set())]);
    start = [{ to: search, twice: false }, ...start];
  }
  return { sets, label, spans, edges, start, search, rough };
}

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
 * @param {ReturnType<typeof buildGraph>} graph @param {number} [budget] How much work to spend.
 * @returns {{ suspects: Suspect[], complete: boolean }}
 */
export function findSuspects(graph, budget = 3_000_000) {
  const { sets, label, spans, edges, start, search } = graph;
  const count = label.length;
  let work = budget;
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
    /** @type {{ home: number, pump: import('./charset.js').Set[] } | null} */ let best = null;
    for (const home of list.slice(0, 6)) {
      const pump = twoWays(home, best ? best.pump.length : Infinity);
      if (pump === null) break;
      if (pump.length) best = { home, pump };
      if (work <= 0) break;
    }
    const prefix = best && shortest(best.home);
    if (best && prefix !== null) suspects.push({ kind: 'loop', prefix, pump: best.pump, spans: [spans[best.home]] });
  }

  /** @param {number} home @param {number} longest @returns {import('./charset.js').Set[] | null} Empty if there is nothing shorter, null if there is none at all. */
  function twoWays(home, longest) {
    /** @type {Map<number, { from: number, set: import('./charset.js').Set }>} */ const seen = new Map();
    const key = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ split) => (a * count + b) * 2 + split;
    const goal = key(home, home, 1);
    let queue = [key(home, home, 0)];
    seen.set(queue[0], { from: -1, set: [] });
    for (let length = 1; queue.length; length++) {
      if (length >= longest) return [];
      const next = [];
      for (const state of queue) {
        const split = state % 2;
        const a = Math.floor(state / 2 / count);
        const b = Math.floor(state / 2) % count;
        for (const x of inside[a]) for (const y of inside[b]) {
          if (--work <= 0) return [];
          const set = common(x.to, y.to);
          if (!set.length) continue;
          const to = key(x.to, y.to, split || x.to !== y.to || (a === b && x.twice) ? 1 : 0);
          if (seen.has(to)) continue;
          seen.set(to, { from: state, set });
          if (to === goal) return trace(seen, goal);
          next.push(to);
        }
      }
      queue = next;
    }
    return null;
  }

  // Three fingers: one stays in the first loop, one stays in the second, one moves across.
  const reachable = closure(loops.map((l) => l.id));
  for (const first of loops) for (const second of loops) {
    if (first.id === second.id || !reachable.get(first.id)?.has(second.id)) continue;
    let tries = 0;
    pair: for (const p of first.list) for (const q of second.list) {
      if (++tries > 36 || work <= 0) break pair;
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
      if (prefix === null) continue;
      suspects.push({ kind: 'pair', prefix, pump: trace(seen, goal), spans: first.id === component[search] ? [spans[q]] : [spans[p], spans[q]] });
      break pair;
    }
  }
  return { suspects, complete: work > 0 && !graph.rough };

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
