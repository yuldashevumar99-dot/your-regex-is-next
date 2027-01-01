import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Unsupported, parse } from '../src/parse.js';
import { compile, run } from '../src/vm.js';

// The step counter is a second regex engine. It is only worth something if it agrees with the first one.
// So: thousands of random regexes on random texts, and both engines must find the same thing in the same place.

const SETS = ['[\\w--a]', '[\\w&&[^b]]', '[[ab]c]', '[^[ab]1]', '[\\w--[a-c]--\\d]', '[[a-c]&&[b-d]&&\\w]', '[a-c[1-9]-]', '[\\p{L}--é]'];
const ATOMS = ['a', 'b', 'c', '.', '\\w', '\\d', '\\s', '\\W', '\\S', '[ab]', '[^a]', '[a-c]', '[\\w-]', '\\b', '\\B', '^', '$', '-', '1', ' ', '\\n', 'é', '\\x61', '\\u0062'];
const AGAIN = ['*', '+', '?', '*?', '+?', '??', '{2}', '{1,2}', '{0,3}?', '{2,}'];
const FLAGS = ['', 'i', 'g', 'm', 's', 'u', 'gi', 'y', 'gm', 'gu', 'im', 'v'];
const LETTERS = ['a', 'b', 'c', '-', '1', ' ', '\n', 'é', 'A', '😀'];

/** The same numbers every time, so a failure can be repeated. @param {number} seed */
function dice(seed) {
  const roll = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return { roll, pick: (/** @type {string[]} */ list) => list[Math.floor(roll() * list.length)] };
}

/** @param {ReturnType<typeof dice>} d @param {number} depth @param {{ count: number, flags: string }} groups @returns {string} */
function invent(d, depth, groups) {
  const r = d.roll();
  const deeper = () => invent(d, depth - 1, groups);
  if (depth <= 0 || r < 0.35) return d.pick(groups.flags === 'v' ? [...ATOMS, ...SETS] : ATOMS);
  if (r < 0.6) return deeper() + deeper() + (d.roll() < 0.5 ? deeper() : '');
  if (r < 0.72) return `(?:${deeper()}|${deeper()})`;
  if (r < 0.82) return groups.count++, `(${deeper()})`;
  if (r < 0.86) return `${d.pick(['(?=', '(?!', '(?<=', '(?<!'])}${deeper()})`;
  if (r < 0.89 && groups.count) return `\\${1 + Math.floor(d.roll() * groups.count)}`;
  return `(?:${deeper()})${d.pick(AGAIN)}`;
}

/** V8 looks for an empty match in the middle of an emoji too. The standard says it shouldn't, so that doesn't count. @param {string} text @param {number} i */
const inEmoji = (text, i) => /[\ud800-\udbff]/.test(text[i - 1] ?? '') && /[\udc00-\udfff]/.test(text[i] ?? '');

test('the step counter finds what the real engine finds', () => {
  const d = dice(20270101);
  let compared = 0;
  while (compared < 40_000) {
    const flags = d.pick(FLAGS);
    const source = invent(d, 4, { count: 0, flags });
    let real;
    let program;
    try {
      real = new RegExp(source, flags);
      program = compile(parse(source, flags));
    } catch (error) {
      if (error instanceof Unsupported || error instanceof SyntaxError) continue;
      throw error;
    }
    for (let i = 0; i < 4; i++) {
      const text = Array.from({ length: Math.floor(d.roll() * 9) }, () => d.pick(LETTERS)).join('');
      real.lastIndex = 0;
      /** @type {RegExpExecArray | null} */ const expected = real.exec(text);
      if (expected && inEmoji(text, expected.index)) continue;
      const { matched, stopped, captures } = run(program, text, 2_000_000);
      if (stopped) continue;
      /** @type {(string | undefined)[] | null} */ const found = matched ? Array.from({ length: captures.length / 2 }, (_, g) => (captures[2 * g + 1] < 0 ? undefined : text.slice(captures[2 * g], captures[2 * g + 1]))) : null;
      assert.deepEqual(found, expected && [...expected], `/${source}/${flags} on ${JSON.stringify(text)}`);
      if (expected) assert.equal(captures[0], expected.index);
      compared++;
    }
  }
});

test('with the g flag it counts every match, not only the first', () => {
  const text = 'ab'.repeat(500);
  const steps = (/** @type {string} */ flags) => run(compile(parse('ab', flags)), text).steps;
  assert.ok(steps('g') > 400 * steps(''));
});

test('it stops at the limit', () => {
  const result = run(compile(parse('^(a+)+$')), `${'a'.repeat(40)}!`, 10_000);
  assert.equal(result.stopped, true);
  assert.ok(result.steps <= 10_001);
});
