import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gun } from '../bin/fire.js';
import { build, check } from '../src/check.js';
import { confirm } from '../src/confirm.js';
import { attackCode, duration, waitText } from '../src/words.js';
import { FINE, SLOW } from './famous.js';

const load = gun();

for (const [name, [source, flags]] of Object.entries(SLOW)) {
  test(`freezes: ${name}`, async () => {
    const result = check(source, flags);
    assert.ok('attack' in result, `said ${result.verdict}`);
    // Counting isn't enough. The real engine has to get stuck on the text too.
    const proof = await confirm(result, load(source, flags));
    assert.ok(proof && proof.enough <= 100_000, `no proof: ${JSON.stringify(proof)}`);
  });
}

for (const [name, [source, flags]] of Object.entries(FINE)) {
  test(`fine: ${name}`, () => assert.equal(check(source, flags).verdict, 'fine'));
}

test('exponential and polynomial are told apart', () => {
  const grows = (/** @type {string} */ source) => {
    const result = check(source);
    return 'attack' in result ? result.degree : 0;
  };
  assert.equal(grows('^(a+)+$'), Infinity);
  assert.equal(grows('^a*a*$'), 2);
  assert.equal(grows('^a*a*a*$'), 3);
  assert.equal(grows('a+$'), 2, 'the search itself is a loop too');
});

test('the line of code it prints is the text it fired', () => {
  for (const [source, flags] of Object.values(SLOW)) {
    const result = check(source, flags);
    assert.ok('attack' in result);
    for (const length of [result.length, 50, 51]) {
      assert.equal(new Function(`return ${attackCode(result.attack, length)}`)(), build(result.attack, length));
    }
  }
});

test('something it cannot read is not called fine', () => {
  assert.equal(check('^\\p{RGI_Emoji}+$', 'v').verdict, 'unknown');
});

test('a broken regex throws, like in JavaScript', () => {
  assert.throws(() => check('('), SyntaxError);
});

test('waiting times are in words', () => {
  assert.equal(duration(1), '1 second');
  assert.equal(duration(90), '1.5 minutes');
  assert.equal(duration(3600 * 24 * 3), '3 days');
  assert.equal(duration(1e30), 'longer than the universe has existed');
  assert.equal(waitText({ degree: 2, factor: 1, length: 1000 }), 'Twice as many: 4 seconds.');
  assert.equal(waitText({ degree: Infinity, factor: 2, length: 28 }), '40: 1.1 hours.');
});
