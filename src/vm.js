import { WORD, foldCase, has, union } from './charset.js';

/** @typedef {import('./parse.js').Node} Node */
/** @typedef {import('./parse.js').Regex} Regex */

// A backtracking matcher that works like the one in your browser and counts every step it takes.
// Counting beats timing: the number is the same on every machine, on every run.

const MATCH = 0, SET = 1, BACK = 2, JUMP = 3, SPLIT = 4, SAVE = 5, START = 6, END = 7, BOUND = 8,
  LOOK = 9, REF = 10, RESET = 11, ZERO = 12, LOOP = 13, MARK = 14, NEXT = 15;

/** Can this node match without reading anything? @param {Node} n @returns {boolean} */
export function nullable(n) {
  switch (n.type) {
    case 'set': return false;
    case 'seq': return n.items.every(nullable);
    case 'alt': return n.options.some(nullable);
    case 'repeat': return n.min === 0 || nullable(n.node);
    case 'group': return nullable(n.node);
    default: return true;
  }
}

/** @param {Regex} regex */
export function compile(regex) {
  /** @type {number[]} */ const op = [];
  /** @type {number[]} */ const a = [];
  /** @type {number[]} */ const b = [];
  /** @type {import('./charset.js').Set[]} */ const sets = [];
  /** @type {{ count: number, mark: number, min: number, max: number, lazy: boolean, body: number, exit: number }[]} */ const loops = [];
  let registers = 2 * (regex.groups + 1);

  const emit = (/** @type {number} */ o, x = 0, y = 0) => (op.push(o), a.push(x), b.push(y), op.length - 1);
  const label = () => op.length;

  /** @param {Node} n @param {boolean} back Lookbehind reads right to left. */
  function gen(n, back) {
    switch (n.type) {
      case 'set': emit(back ? BACK : SET, sets.push(n.set) - 1); return;
      case 'seq': for (const item of back ? [...n.items].reverse() : n.items) gen(item, back); return;
      case 'alt': {
        /** @type {number[]} */ const ends = [];
        n.options.forEach((option, i) => {
          if (i === n.options.length - 1) return gen(option, back);
          const split = emit(SPLIT, label() + 1);
          gen(option, back);
          ends.push(emit(JUMP));
          b[split] = label();
        });
        for (const e of ends) a[e] = label();
        return;
      }
      case 'group':
        emit(SAVE, 2 * n.index + (back ? 1 : 0));
        gen(n.node, back);
        emit(SAVE, 2 * n.index + (back ? 0 : 1));
        return;
      case 'assert':
        if (n.kind === 'start') emit(START, n.multiline ? 1 : 0);
        else if (n.kind === 'end') emit(END, n.multiline ? 1 : 0);
        else emit(BOUND, n.kind === 'notword' ? 1 : 0, n.fold ? 1 : 0);
        return;
      case 'backref': emit(REF, n.name ? regex.names.get(n.name) ?? 0 : n.index, (n.fold ? 1 : 0) | (back ? 2 : 0)); return;
      case 'look': {
        const look = emit(LOOK, 0, n.negative ? 1 : 0);
        gen(n.node, n.behind);
        emit(MATCH);
        a[look] = label();
        return;
      }
      case 'repeat': repeat(n, back);
    }
  }

  /** @param {Extract<Node, { type: 'repeat' }>} n @param {boolean} back */
  function repeat(n, back) {
    if (n.max === 0) return;
    const simple = n.min <= 1 && (n.max === Infinity || n.max === 1) && !nullable(n.node) && n.caps[0] > n.caps[1];
    if (simple && n.max === 1) {
      if (n.min === 1) return gen(n.node, back);
      const split = emit(SPLIT);
      gen(n.node, back);
      aim(split, split + 1, label(), n.lazy);
    } else if (simple && n.min === 0) {
      const split = emit(SPLIT);
      gen(n.node, back);
      emit(JUMP, split);
      aim(split, split + 1, label(), n.lazy);
    } else if (simple) {
      const top = label();
      gen(n.node, back);
      const split = emit(SPLIT);
      aim(split, top, label(), n.lazy);
    } else {
      const loop = { count: registers++, mark: registers++, min: n.min, max: n.max, lazy: n.lazy, body: 0, exit: 0 };
      const id = loops.push(loop) - 1;
      emit(ZERO, loop.count);
      const top = emit(LOOP, id);
      loop.body = label();
      emit(MARK, loop.mark);
      if (n.caps[0] <= n.caps[1]) emit(RESET, 2 * n.caps[0], 2 * n.caps[1] + 1);
      gen(n.node, back);
      emit(NEXT, id, top);
      loop.exit = label();
    }
  }

  const aim = (/** @type {number} */ split, /** @type {number} */ body, /** @type {number} */ exit, /** @type {boolean} */ lazy) => {
    a[split] = lazy ? exit : body;
    b[split] = lazy ? body : exit;
  };

  gen(regex.node, false);
  emit(MATCH);
  return { op: Uint8Array.from(op), a: Int32Array.from(a), b: Int32Array.from(b), sets, loops, registers, regex };
}

const TOO_MANY = Symbol('too many steps');

/**
 * Runs the regex on the text the way `regex.test(text)` does. With the g flag it goes on after every match, like replace().
 * @param {ReturnType<typeof compile>} program @param {string} text @param {number} [limit]
 * @returns {{ matched: boolean, steps: number, stopped: boolean, captures: number[] }}
 */
export function run(program, text, limit = Infinity) {
  const { op, a, b, sets, loops, regex } = program;
  const unicode = regex.unicode;
  const length = text.length;
  const reg = new Int32Array(program.registers).fill(-1);
  let stack = new Int32Array(1536);
  let top = 0;
  let trail = new Int32Array(1024);
  let changes = 0;
  let steps = 0;

  const write = (/** @type {number} */ r, /** @type {number} */ value) => {
    if (changes + 2 > trail.length) trail = grow(trail);
    trail[changes++] = r;
    trail[changes++] = reg[r];
    reg[r] = value;
  };
  const undo = (/** @type {number} */ to) => {
    while (changes > to) {
      changes -= 2;
      reg[trail[changes]] = trail[changes + 1];
    }
  };
  const push = (/** @type {number} */ pc, /** @type {number} */ pos) => {
    if (top + 3 > stack.length) stack = grow(stack);
    stack[top++] = pc;
    stack[top++] = pos;
    stack[top++] = changes;
  };
  const isWord = (/** @type {number} */ i, /** @type {number} */ fold) => {
    if (i < 0 || i >= length) return false;
    const c = text.charCodeAt(i);
    return has(WORD, c) || (fold === 1 && (c === 0x17f || c === 0x212a));
  };
  const newline = (/** @type {number} */ c) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;

  /** @param {number} pc @param {number} pos @returns {number} Where the match ended, or -1. */
  function go(pc, pos) {
    const base = top;
    for (;;) {
      if (++steps > limit) throw TOO_MANY;
      let ok = true;
      switch (op[pc]) {
        case MATCH: top = base; return pos;
        case SET:
          if (pos < length) {
            let c = text.charCodeAt(pos);
            let width = 1;
            if (unicode && c >= 0xd800 && c < 0xdc00 && pos + 1 < length) {
              const next = text.charCodeAt(pos + 1);
              if (next >= 0xdc00 && next < 0xe000) (c = (c - 0xd800) * 0x400 + next - 0xdc00 + 0x10000), (width = 2);
            }
            if (has(sets[a[pc]], c)) (pos += width), pc++;
            else ok = false;
          } else ok = false;
          break;
        case BACK:
          if (pos > 0) {
            let c = text.charCodeAt(pos - 1);
            let width = 1;
            if (unicode && c >= 0xdc00 && c < 0xe000 && pos > 1) {
              const before = text.charCodeAt(pos - 2);
              if (before >= 0xd800 && before < 0xdc00) (c = (before - 0xd800) * 0x400 + c - 0xdc00 + 0x10000), (width = 2);
            }
            if (has(sets[a[pc]], c)) (pos -= width), pc++;
            else ok = false;
          } else ok = false;
          break;
        case JUMP: pc = a[pc]; break;
        case SPLIT: push(b[pc], pos); pc = a[pc]; break;
        case SAVE: write(a[pc], pos); pc++; break;
        case START: if (pos === 0 || (a[pc] && newline(text.charCodeAt(pos - 1)))) pc++; else ok = false; break;
        case END: if (pos === length || (a[pc] && newline(text.charCodeAt(pos)))) pc++; else ok = false; break;
        case BOUND: if ((isWord(pos - 1, b[pc]) !== isWord(pos, b[pc])) !== (a[pc] === 1)) pc++; else ok = false; break;
        case RESET: for (let r = a[pc]; r <= b[pc]; r++) if (reg[r] !== -1) write(r, -1); pc++; break;
        case ZERO: write(a[pc], 0); pc++; break;
        case MARK: write(a[pc], pos); pc++; break;
        case LOOP: {
          const l = loops[a[pc]];
          if (reg[l.count] < l.min) pc = l.body;
          else if (reg[l.count] >= l.max) pc = l.exit;
          else push(l.lazy ? l.body : l.exit, pos), (pc = l.lazy ? l.exit : l.body);
          break;
        }
        case NEXT: {
          const l = loops[a[pc]];
          if (reg[l.count] >= l.min && pos === reg[l.mark]) ok = false;
          else write(l.count, reg[l.count] + 1), (pc = b[pc]);
          break;
        }
        case REF: {
          const from = reg[2 * a[pc]];
          const to = reg[2 * a[pc] + 1];
          if (from >= 0 && to >= 0) {
            const size = to - from;
            const start = b[pc] & 2 ? pos - size : pos;
            steps += size;
            const same = start >= 0 && start + size <= length && equal(text.slice(from, to), text.slice(start, start + size), (b[pc] & 1) === 1);
            if (same) pos = b[pc] & 2 ? start : pos + size;
            else ok = false;
          }
          if (ok) pc++;
          break;
        }
        case LOOK: {
          const mark = changes;
          const found = go(pc + 1, pos) >= 0;
          if (b[pc]) {
            undo(mark);
            ok = !found;
          } else ok = found;
          if (ok) pc = a[pc];
          break;
        }
      }
      if (ok) continue;
      if (top === base) return -1;
      top -= 3;
      pc = stack[top];
      pos = stack[top + 1];
      undo(stack[top + 2]);
    }
  }

  const sticky = regex.flags.includes('y');
  const all = regex.flags.includes('g');
  /** @type {number[]} */ let captures = []; // Of the first match.
  let matched = false;
  try {
    for (let start = 0; start <= length; ) {
      const end = go(0, start);
      if (end >= 0 && !matched) {
        matched = true;
        reg[0] = start;
        reg[1] = end;
        captures = [...reg.slice(0, 2 * (regex.groups + 1))];
      }
      if (end >= 0 ? !all : sticky) break;
      undo(0);
      reg[0] = reg[1] = -1;
      top = 0;
      if (end > start) {
        start = end;
        continue;
      }
      const c = text.charCodeAt(start);
      const next = text.charCodeAt(start + 1);
      start += unicode && c >= 0xd800 && c < 0xdc00 && next >= 0xdc00 && next < 0xe000 ? 2 : 1;
    }
    return { matched, steps, stopped: false, captures };
  } catch (error) {
    if (error !== TOO_MANY) throw error;
    return { matched, steps, stopped: true, captures };
  }
}

/** @param {string} x @param {string} y @param {boolean} fold */
const equal = (x, y, fold) => x === y || (fold && [...x].every((c, i) => {
  const d = y[i];
  return c === d || has(foldCase(union([[c.charCodeAt(0), c.charCodeAt(0)]])), d?.charCodeAt(0) ?? -1);
}));

/** @param {Int32Array} old */
function grow(old) {
  const bigger = new Int32Array(old.length * 2);
  bigger.set(old);
  return bigger;
}
