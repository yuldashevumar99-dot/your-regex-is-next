import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extract } from '../src/extract.js';

/** @param {string} code */
const sources = (code) => extract(code).found.map((f) => f.source);

test('a slash can be a regex or a division', () => {
  assert.deepEqual(sources('const a = /x+/;'), ['x+']);
  assert.deepEqual(sources('const a = b / c / d;'), []);
  assert.deepEqual(sources('const a = (b + c) / 2; const d = /y/;'), ['y']);
  assert.deepEqual(sources('if (ok) /x/.test(y)'), ['x']);
  assert.deepEqual(sources('const half = sizes[0] / 2, all = /z/'), ['z']);
  assert.deepEqual(sources('i++ / 2; return /x/'), ['x']);
  assert.deepEqual(sources('a.return / 2 / b'), []);
  assert.deepEqual(sources('() => { return /in braces/ }'), ['in braces']);
});

test('comments, strings and templates are not code', () => {
  assert.deepEqual(sources('// /a/\n/* /b/ */ "/c/"; \'/d/\'; `/e/`'), []);
  assert.deepEqual(sources('`${/inside/.test(x)} /outside/`'), ['inside']);
  assert.deepEqual(sources('const url = "https://a.uz"; const r = /x/'), ['x']);
  assert.deepEqual(sources("it's fine // an open quote ends with its line\nconst r = /x/"), ['x']);
});

test('tags are not regexes', () => {
  assert.deepEqual(sources('const a = <br />; const b = <p>1 / 2</p>; const c = /x/;'), ['x']);
});

test('classes may hold a slash', () => {
  assert.deepEqual(sources('/[/]+\\/x/.test(a)'), ['[/]+\\/x']);
});

test('RegExp() with a plain string', () => {
  assert.deepEqual(sources('new RegExp("^a\\\\d+$", "i")'), ['^a\\d+$']);
  assert.deepEqual(sources("RegExp('x+')"), ['x+']);
  assert.deepEqual(sources('new RegExp(String.raw`\\d+`)'), ['\\d+']);
  assert.equal(extract('new RegExp("x+", "gi")').found[0].flags, 'gi');
});

test('RegExp() with anything else can only be counted', () => {
  assert.deepEqual(extract('new RegExp(input); new RegExp("^" + name); new RegExp(`${a}`)'), { found: [], dynamic: 3 });
  assert.equal(extract('new RegExp(/x/)').dynamic, 0);
});

test('lines and columns', () => {
  const { found } = extract('const a = 1;\n\n  const b = /x/, c = /y/;\r\nconst d = /z/;');
  assert.deepEqual(found.map((f) => [f.source, f.line, f.column]), [['x', 3, 13], ['y', 3, 22], ['z', 4, 11]]);
});

test('broken code does not stop it', () => {
  assert.deepEqual(sources('const a = /unclosed\nconst b = /x/;'), ['x']);
  assert.deepEqual(sources('}}}) ` ${'), []);
});
