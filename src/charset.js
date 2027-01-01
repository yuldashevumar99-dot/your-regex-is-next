// A character set is a sorted list of [low, high] ranges that never touch each other.

export const MAX = 0x10ffff;

/** @typedef {[number, number][]} Set */

/** @param {[number, number][]} ranges @returns {Set} */
export function normalize(ranges) {
  const sorted = ranges.filter(([lo, hi]) => lo <= hi).sort((a, b) => a[0] - b[0]);
  /** @type {Set} */
  const out = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/** @param {Set[]} sets */
export const union = (...sets) => normalize(sets.flat().map(([a, b]) => [a, b]));

/** @param {Set} set @returns {Set} */
export function negate(set) {
  /** @type {Set} */
  const out = [];
  let from = 0;
  for (const [lo, hi] of set) {
    if (lo > from) out.push([from, lo - 1]);
    from = hi + 1;
  }
  if (from <= MAX) out.push([from, MAX]);
  return out;
}

/** @param {Set} a @param {Set} b @returns {Set} */
export function intersect(a, b) {
  /** @type {Set} */
  const out = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (lo <= hi) out.push([lo, hi]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return out;
}

/**
 * Cuts all characters into corners, so that no set can tell two characters of one corner apart.
 * Trying one character from each corner is as good as trying all of them.
 * @param {Set[]} sets Most important first, because it stops at about 20 corners. The corners come in the same order.
 */
export function corners(sets) {
  /** @type {Set[]} */
  let parts = [[[0, MAX]]];
  for (const set of sets) {
    if (parts.length > 12) break;
    /** @type {Set[]} */ const rest = [];
    parts = parts.map((part) => {
      const inside = intersect(part, set);
      const outside = intersect(part, negate(set));
      if (!inside.length || !outside.length) return part;
      rest.push(outside);
      return inside;
    });
    parts.push(...rest);
  }
  return parts;
}

/** @param {Set} set @param {number} c */
export function has(set, c) {
  let lo = 0;
  let hi = set.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (c < set[mid][0]) hi = mid - 1;
    else if (c > set[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// Characters that are easy to read in a report, best first.
const NICE = [..."a0 -.xA1b_/:,=\"'<>(){}[]!?@#%&*+;|~^$`\\cdefghijklmnopqrstuvwyzBCDEFGHIJKLMNOPQRSTUVWXYZ23456789\t\n"].map((c) => c.codePointAt(0) ?? 0);

/** One character from the set, a readable one if there is any. @param {Set} set @returns {number} */
export function pick(set) {
  for (const c of NICE) if (has(set, c)) return c;
  for (const [lo, hi] of set) {
    // Half a surrogate pair is a character nobody can paste.
    if (hi < 0xd800 || lo > 0xdfff) return lo;
    if (lo < 0xd800) return lo;
    if (hi > 0xdfff) return 0xe000;
  }
  return set.length ? set[0][0] : -1;
}

export const ANY = normalize([[0, MAX]]);
export const DIGIT = normalize([[0x30, 0x39]]);
export const WORD = normalize([[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]);
export const SPACE = normalize([[9, 13], [32, 32], [160, 160], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]);
export const NEWLINE = normalize([[10, 10], [13, 13], [0x2028, 0x2029]]);
export const DOT = negate(NEWLINE);

/** The other case of every letter in the set, for the i flag. @param {Set} set @returns {Set} */
export function foldCase(set) {
  /** @type {[number, number][]} */
  const extra = [];
  for (const [lo, hi] of set) {
    // Latin, Greek, Cyrillic and Armenian. Nobody writes the rest into a regex.
    for (let c = lo; c <= Math.min(hi, 0x587); c++) {
      const s = String.fromCharCode(c);
      for (const v of [s.toLowerCase(), s.toUpperCase()]) if (v.length === 1 && v !== s) {
        const code = v.charCodeAt(0);
        if (!(c > 127 && code < 128)) extra.push([code, code]);
      }
    }
  }
  return extra.length ? union(set, extra) : set;
}

/** @type {Map<string, Set>} */
const properties = new Map();

/** \p{...}: ask the engine itself, once, and remember the answer. @param {string} escape @returns {Set} */
export function property(escape) {
  const known = properties.get(escape);
  if (known) return known;
  const test = new RegExp(`^${escape}$`, 'u');
  /** @type {[number, number][]} */
  const out = [];
  for (let c = 0; c <= 0x323af; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    if (!test.test(String.fromCodePoint(c))) continue;
    const last = out[out.length - 1];
    if (last && last[1] === c - 1) last[1] = c;
    else out.push([c, c]);
  }
  properties.set(escape, out);
  return out;
}
