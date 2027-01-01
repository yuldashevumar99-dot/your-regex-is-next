import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/cli.js', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'regex-'));
after(() => rmSync(folder, { recursive: true }));

writeFileSync(join(folder, 'bad.js'), "export const name = (s) => /^(\\w+\\s?)*$/.test(s);\n");
writeFileSync(join(folder, 'good.ts'), 'export const year = (s: string) => /^\\d{4}$/.test(s);\n');
mkdirSync(join(folder, 'node_modules'));
writeFileSync(join(folder, 'node_modules', 'theirs.js'), '/^(a+)+$/.test(x)');

/** @param {string[]} args */
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: folder, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });

test('a folder with a problem', () => {
  const { status, stdout } = run('.');
  assert.equal(status, 1);
  assert.match(stdout, /^bad\.js:1:28$/m);
  assert.match(stdout, /characters freeze it for a second/);
  assert.match(stdout, /Proof: \d+ characters took [\d,]+ ms on this computer/);
  assert.match(stdout, /Read 2 regexes in 2 files\. 1 can freeze\./);
  assert.doesNotMatch(stdout, /theirs/);
});

test('a file without one', () => {
  const { status, stdout } = run('good.ts');
  assert.equal(status, 0);
  assert.match(stdout, /I found no way to freeze them/);
});

test('a regex on the command line', () => {
  assert.equal(run('/^(a+)+$/').status, 1);
  assert.equal(run('/^a+$/').status, 0);
});

test('a limit that protects', () => {
  assert.equal(run('--length', '20', 'bad.js').status, 0);
  assert.equal(run('--length', '40', 'bad.js').status, 1);
});

test('JSON', () => {
  const { status, stdout } = run('--json', '.');
  assert.equal(status, 1);
  const { files, regexes, problems } = JSON.parse(stdout);
  assert.deepEqual([files, regexes, problems.length], [2, 2, 1]);
  assert.equal(problems[0].verdict, 'exponential');
  assert.ok(problems[0].proof.ms > 0);
});

test('GitHub annotations', () => {
  const { stdout } = run('--github', '.');
  assert.match(stdout, /^::error file=bad\.js,line=1,col=28,title=This regex can freeze::\d+ characters freeze it for a second: "a"\.repeat\(\d+\)/m);
});

test('mistakes', () => {
  for (const args of [[], ['nope.js'], ['/(/'], ['--length', 'many', '.'], ['--what']]) {
    const { status } = run(...args);
    assert.equal(status, 2, args.join(' '));
  }
  assert.equal(run('--help').status, 0);
  assert.match(run('--version').stdout, /^\d+\.\d+\.\d+$/m);
});
