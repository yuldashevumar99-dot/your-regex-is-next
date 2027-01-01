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
  assert.ok(grows(String.raw`\{.*a.*b.*c.*d.*\}`) < 9, 'a long row of loops only looks exponential for a while');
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

test('the proof never claims more than the engine showed', async () => {
  const attack = { prefix: '', pump: 'a', suffix: '!' };
  const exponential = { verdict: /** @type {const} */ ('exponential'), degree: Infinity, factor: 2, attack, length: 30, spans: [], curve: [] };
  const polynomial = { ...exponential, verdict: /** @type {const} */ ('polynomial'), degree: 2, factor: 1, length: 20_000 };
  /** An engine that needs this many milliseconds. @param {(length: number) => number} time */
  const engine = (time) => (/** @type {string} */ text, /** @type {number} */ limit) => (time(text.length) > limit ? null : time(text.length));

  const good = await confirm(exponential, engine((n) => 2 ** (n - 25)));
  assert.ok(good && Math.abs(good.enough - 35) <= 1, JSON.stringify(good));
  const far = await confirm(polynomial, engine((n) => (n / 2000) ** 2));
  assert.ok(far && Math.abs(far.enough / 63_246 - 1) < 0.01, JSON.stringify(far));
  const near = await confirm({ ...exponential, length: 90 }, engine((n) => 2 ** (n - 25)));
  assert.ok(near && near.enough <= 36, `found its way back: ${JSON.stringify(near)}`);

  assert.equal(await confirm(exponential, engine((n) => 2 ** Math.min(n - 25, 3))), null, 'a loop that ends before it gets slow');
  assert.equal(await confirm(polynomial, engine(() => 0.01)), null, 'an engine that is too clever');
  const steep = await confirm({ ...exponential, factor: 50 }, engine((n) => 50 ** (n - 30)));
  assert.ok(steep && steep.enough <= 32, `one more character is enough to get stuck: ${JSON.stringify(steep)}`);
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
