import { ANY, DIGIT, DOT, SPACE, WORD, foldCase, intersect, negate, normalize, property, union } from './charset.js';

/**
 * @typedef {import('./charset.js').Set} Set
 * @typedef {{ from: number, to: number }} Span
 * @typedef {Span & (
 *   | { type: 'set', set: Set }
 *   | { type: 'seq', items: Node[] }
 *   | { type: 'alt', options: Node[] }
 *   | { type: 'repeat', node: Node, min: number, max: number, lazy: boolean, caps: [number, number] }
 *   | { type: 'group', node: Node, index: number }
 *   | { type: 'look', node: Node, behind: boolean, negative: boolean }
 *   | { type: 'assert', kind: 'start' | 'end' | 'word' | 'notword', multiline: boolean, fold: boolean }
 *   | { type: 'backref', index: number, name: string, fold: boolean }
 * )} Node
 * @typedef {{ node: Node, groups: number, names: Map<string, number>, flags: string, unicode: boolean, source: string }} Regex
 */

/** Something this parser doesn't know. Not the same as an invalid regex. */
export class Unsupported extends Error {}

/**
 * Reads a JavaScript regex. JavaScript itself decides first if it is valid, so the code below
 * never has to guess what a broken regex meant.
 * @param {string} source @param {string} [flags] @returns {Regex}
 */
export function parse(source, flags = '') {
  new RegExp(source, flags);

  const unicode = /[uv]/.test(flags);
  const sets = flags.includes('v');
  let ignoreCase = flags.includes('i');
  let multiline = flags.includes('m');
  let dotAll = flags.includes('s');

  let at = 0;
  let groups = 0;
  /** @type {Map<string, number>} */
  const names = new Map();
  const { count: totalGroups, named: hasNames } = countGroups(source);

  const more = () => at < source.length;
  const eat = (/** @type {string} */ s) => source.startsWith(s, at) && ((at += s.length), true);
  const char = () => {
    const c = unicode ? source.codePointAt(at) ?? 0 : source.charCodeAt(at);
    at += c > 0xffff ? 2 : 1;
    return c;
  };
  const one = (/** @type {number} */ c) => normalize([[c, c]]);
  const fold = (/** @type {Set} */ set) => (ignoreCase ? foldCase(set) : set);

  /** @returns {Node} */
  function alternatives() {
    const from = at;
    const options = [sequence()];
    while (eat('|')) options.push(sequence());
    return options.length === 1 ? options[0] : { type: 'alt', options, from, to: at };
  }

  /** @returns {Node} */
  function sequence() {
    const from = at;
    /** @type {Node[]} */
    const items = [];
    while (more() && source[at] !== '|' && source[at] !== ')') items.push(term());
    return items.length === 1 ? items[0] : { type: 'seq', items, from, to: at };
  }

  /** @returns {Node} */
  function term() {
    const from = at;
    const before = groups;
    const node = atom();
    const q = quantifier();
    if (!q) return node;
    return { type: 'repeat', node, ...q, caps: [before + 1, groups], from, to: at };
  }

  function quantifier() {
    let min;
    let max;
    if (eat('*')) [min, max] = [0, Infinity];
    else if (eat('+')) [min, max] = [1, Infinity];
    else if (eat('?')) [min, max] = [0, 1];
    else {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at, at + 40));
      if (!m) return null;
      at += m[0].length;
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
    }
    return { min, max, lazy: eat('?') };
  }

  /** @returns {Node} */
  function atom() {
    const from = at;
    if (eat('^')) return { type: 'assert', kind: 'start', multiline, fold: false, from, to: at };
    if (eat('$')) return { type: 'assert', kind: 'end', multiline, fold: false, from, to: at };
    if (eat('.')) return { type: 'set', set: dotAll ? ANY : DOT, from, to: at };
    if (eat('[')) return { type: 'set', set: characterClass(), from, to: at };
    if (eat('(')) return group(from);
    if (eat('\\')) return escape(from);
    return { type: 'set', set: fold(one(char())), from, to: at };
  }

  /** @param {number} from @returns {Node} */
  function group(from) {
    /** @param {Node} node @returns {Node} */
    const close = (node) => {
      if (!eat(')')) throw new Unsupported('unclosed group');
      return node;
    };
    for (const [open, behind, negative] of /** @type {const} */ ([['?=', false, false], ['?!', false, true], ['?<=', true, false], ['?<!', true, true]])) {
      if (!eat(open)) continue;
      const node = close(alternatives());
      return { type: 'look', node, behind, negative, from, to: at };
    }
    if (eat('?<')) {
      const name = source.slice(at, source.indexOf('>', at));
      at += name.length + 1;
      const index = ++groups;
      names.set(name, index);
      const node = close(alternatives());
      return { type: 'group', node, index, from, to: at };
    }
    const modifiers = /^\?([ims]*)(?:-([ims]*))?:/.exec(source.slice(at, at + 12));
    if (modifiers) {
      at += modifiers[0].length;
      const saved = [ignoreCase, multiline, dotAll];
      const set = (/** @type {string} */ f, /** @type {boolean} */ now) => (modifiers[1].includes(f) ? true : modifiers[2]?.includes(f) ? false : now);
      [ignoreCase, multiline, dotAll] = [set('i', ignoreCase), set('m', multiline), set('s', dotAll)];
      const node = close(alternatives());
      [ignoreCase, multiline, dotAll] = saved;
      return node;
    }
    if (source[at] === '?') throw new Unsupported(`I don't know groups that begin with (${source.slice(at, at + 2)}`);
    const index = ++groups;
    const node = close(alternatives());
    return { type: 'group', node, index, from, to: at };
  }

  /** @param {number} from @returns {Node} */
  function escape(from) {
    if (eat('b')) return { type: 'assert', kind: 'word', multiline, fold: ignoreCase && unicode, from, to: at };
    if (eat('B')) return { type: 'assert', kind: 'notword', multiline, fold: ignoreCase && unicode, from, to: at };
    if (hasNames || unicode) {
      const m = /^k<([^>]+)>/.exec(source.slice(at));
      if (m) {
        at += m[0].length;
        return { type: 'backref', index: 0, name: m[1], fold: ignoreCase, from, to: at };
      }
    }
    const ref = /^[1-9]\d*/.exec(source.slice(at, at + 5));
    if (ref && Number(ref[0]) <= totalGroups) {
      at += ref[0].length;
      return { type: 'backref', index: Number(ref[0]), name: '', fold: ignoreCase, from, to: at };
    }
    return { type: 'set', set: fold(escapedSet(false)), from, to: at };
  }

  /** Everything after a backslash that stands for characters. @param {boolean} inClass @returns {Set} */
  function escapedSet(inClass) {
    if (eat('d')) return DIGIT;
    if (eat('D')) return negate(DIGIT);
    if (eat('w')) return ignoreCase && unicode ? union(WORD, one(0x17f), one(0x212a)) : WORD;
    if (eat('W')) return negate(ignoreCase && unicode ? union(WORD, one(0x17f), one(0x212a)) : WORD);
    if (eat('s')) return SPACE;
    if (eat('S')) return negate(SPACE);
    if (unicode) {
      const m = /^[pP]\{[^}]+\}/.exec(source.slice(at));
      if (m) {
        at += m[0].length;
        // With the v flag a property can stand for whole emoji sequences. Those are texts, not characters.
        if (sets && !valid('\\p' + m[0].slice(1))) throw new Unsupported(`\\${m[0]} stands for more than one character`);
        const set = property('\\p' + m[0].slice(1));
        return m[0][0] === 'P' ? negate(set) : set;
      }
    }
    return one(escapedChar(inClass));
  }

  /** @param {boolean} inClass @returns {number} */
  function escapedChar(inClass) {
    const simple = { t: 9, n: 10, v: 11, f: 12, r: 13 };
    for (const [k, v] of Object.entries(simple)) if (eat(k)) return v;
    if (inClass && eat('b')) return 8;
    const rest = source.slice(at, at + 12);
    let m;
    if ((m = /^c([A-Za-z])/.exec(rest))) return (at += 2), m[1].charCodeAt(0) % 32;
    if (rest[0] === 'c' && !unicode) return 92; // Old rule: a lone \c is a backslash, then a c.
    if ((m = /^x([0-9a-fA-F]{2})/.exec(rest))) return (at += 3), parseInt(m[1], 16);
    if (unicode && (m = /^u\{([0-9a-fA-F]+)\}/.exec(rest))) return (at += m[0].length), parseInt(m[1], 16);
    if (unicode && (m = /^u(d[89ab][0-9a-f]{2})\\u(d[c-f][0-9a-f]{2})/i.exec(rest))) {
      at += m[0].length;
      return (parseInt(m[1], 16) - 0xd800) * 0x400 + (parseInt(m[2], 16) - 0xdc00) + 0x10000;
    }
    if ((m = /^u([0-9a-fA-F]{4})/.exec(rest))) return (at += 5), parseInt(m[1], 16);
    if ((m = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(rest))) return (at += m[0].length), parseInt(m[0], 8);
    return char();
  }

  /** The part after the opening bracket. @returns {Set} */
  function characterClass() {
    const negated = eat('^');
    /** @type {Set[]} */
    const parts = [];
    while (!eat(']')) {
      if (!more()) throw new Unsupported('unclosed class');
      if (sets && source.startsWith('\\q', at)) throw new Unsupported('\\q{} stands for more than one character');
      // With the v flag a class can be [a--b] (a without b) or [a&&b] (only what both have).
      if (sets && eat('--')) parts.push(intersect(parts.pop() ?? [], negate(classPart())));
      else if (sets && eat('&&')) parts.push(intersect(parts.pop() ?? [], classPart()));
      if (sets && /^(?:--|&&|\])/.test(source.slice(at, at + 2))) continue;
      const low = classPart();
      if (sets && source.startsWith('--', at)) {
        parts.push(low);
        continue;
      }
      if (source[at] === '-' && source[at + 1] !== ']' && at + 1 < source.length) {
        const back = at;
        at++;
        const high = classPart();
        if (single(low) && single(high)) {
          parts.push([[low[0][0], high[0][0]]]);
          continue;
        }
        at = back; // Old rule: in [\w-x] the dash is just a dash.
      }
      parts.push(low);
    }
    const set = fold(union(...parts));
    return negated ? negate(set) : set;
  }

  const classPart = () => (eat('\\') ? escapedSet(true) : sets && eat('[') ? characterClass() : one(char()));
  const single = (/** @type {Set} */ s) => s.length === 1 && s[0][0] === s[0][1];

  const node = alternatives();
  if (more()) throw new Unsupported(`unexpected ${source[at]}`);
  return { node, groups, names, flags, unicode, source };
}

/** @param {string} escape */
function valid(escape) {
  try {
    return !!new RegExp(escape, 'u');
  } catch {
    return false;
  }
}

/** @param {string} source */
function countGroups(source) {
  let count = 0;
  let named = false;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '(') {
      if (source[i + 1] !== '?') count++;
      else if (source[i + 2] === '<' && source[i + 3] !== '=' && source[i + 3] !== '!') count++, (named = true);
    }
  }
  return { count, named };
}
