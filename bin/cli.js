#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { check } from '../src/check.js';
import { confirm } from '../src/confirm.js';
import { extract } from '../src/extract.js';
import { attackCode, waitText } from '../src/words.js';
import { gun } from './fire.js';

const HELP = `your-regex-is-next: finds the regex that can freeze your server

  npx github:yuldashevumar99-dot/your-regex-is-next [options] <file, folder or /regex/> ...

  --length <n>   The longest text a stranger can send you. Default 100000.
                 A regex is only reported if a text this long, or shorter, freezes it for a second.
  --json         Print JSON.
  --github       Print GitHub annotations, for use in Actions.
  --no-proof     Don't run the regexes, only count steps. Faster, less exact.
  --help, --version

  Leaves with 1 if something can freeze, 0 if nothing can, 2 if you typed something wrong.`;

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor', 'out']);

/** @typedef {{ file: string, line: number, column: number, source: string, flags: string }} Target */

let options;
try {
  options = parseArgs({
    allowPositionals: true,
    options: {
      length: { type: 'string', default: '100000' }, json: { type: 'boolean' }, github: { type: 'boolean' },
      'no-proof': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
} catch (error) {
  stop(/** @type {Error} */ (error).message);
}
const { values, positionals } = options;
if (values.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}
if (values.help || !positionals.length) {
  console.log(HELP);
  process.exit(values.help ? 0 : 2);
}
const longest = Number(values.length);
if (!Number.isInteger(longest) || longest < 1) stop('--length needs a whole number, like 5000');

/** @type {Target[]} */ const targets = [];
let files = 0;
let dynamic = 0;
for (const argument of positionals) {
  const typed = /^\/(.+)\/([dgimsuvy]*)$/s.exec(argument); // A path like /app/src/routes isn't a regex.
  if (typed && !exists(argument)) {
    try {
      new RegExp(typed[1], typed[2]);
    } catch (error) {
      stop(/** @type {Error} */ (error).message);
    }
    targets.push({ file: '', line: 0, column: 0, source: typed[1], flags: typed[2] });
  } else if (exists(argument)) read(argument, true);
  else stop(`There is no file, folder or regex called ${argument}`);
}

/** @type {Map<string, Awaited<ReturnType<typeof judge>>>} */ const known = new Map();
const load = gun();
const problems = [];
/** @type {(Target & { reason: string })[]} */ const unsure = [];
for (const target of targets) {
  const key = `/${target.source}/${target.flags}`;
  let result = known.get(key);
  if (!result) known.set(key, (result = await judge(target.source, target.flags)));
  if (result.verdict === 'unknown') unsure.push({ ...target, reason: result.reason });
  else if (result.verdict !== 'fine') problems.push({ ...target, ...result });
}

if (values.json) {
  const clean = problems.map(({ curve, spans, factor, degree, ...rest }) => ({ ...rest, degree: Number.isFinite(degree) ? degree : null }));
  console.log(JSON.stringify({ files, regexes: targets.length, problems: clean, unsure, dynamic }, null, 2));
} else if (values.github) {
  const escape = (/** @type {string} */ s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (/** @type {string} */ s) => escape(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  for (const p of problems) {
    console.log(`::error file=${property(p.file)},line=${p.line},col=${p.column},title=This regex can freeze::${escape(`${p.length} characters freeze it for a second: ${attackCode(p.attack, p.length)}`)}`);
  }
  summary();
} else {
  for (const p of problems) show(p);
  summary();
}
process.exitCode = problems.length ? 1 : 0;

/** @param {string} source @param {string} flags */
async function judge(source, flags) {
  const result = check(source, flags);
  if (!('attack' in result)) return result;
  if (values['no-proof']) return result.length <= longest ? { ...result, proof: null } : { verdict: /** @type {const} */ ('fine') };
  // Counting says it needs far more text than anyone can send. Don't waste a second proving it.
  if (result.length > longest * 20) return { verdict: /** @type {const} */ ('fine') };
  const proof = await confirm(result, load(source, flags));
  if (!proof || proof.enough > longest) return { verdict: /** @type {const} */ ('fine') };
  return { ...result, length: proof.enough, proof: { length: proof.length, ms: Math.round(proof.ms) } };
}

/** @param {Target & Extract<Awaited<ReturnType<typeof judge>>, { attack: any }>} p */
function show(p) {
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = (/** @type {number} */ code, /** @type {string} */ s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const printable = (/** @type {string} */ s) => s.replace(/[\0-\x1f\x7f-\x9f\u2028\u2029]/g, '?');
  const wide = p.source.length > 100;
  const source = printable(wide ? p.source.slice(0, 97) + '...' : p.source);
  console.log(paint(36, p.file ? `${p.file}:${p.line}:${p.column}` : 'your regex'));
  console.log(`  /${source}/${wide ? '' : p.flags}`);
  if (!wide) {
    const marks = [...p.source].map((_, i) => (p.spans.some(([from, to]) => i >= from && i < to) ? '^' : ' ')).join('').trimEnd();
    if (marks) console.log(`   ${paint(31, marks)}`);
  }
  console.log(`  ${paint(31, `${p.length.toLocaleString('en')} characters freeze it for a second.`)} ${waitText(p)}`);
  if (p.proof) console.log(`  Proof: ${p.proof.length.toLocaleString('en')} characters took ${p.proof.ms.toLocaleString('en')} ms on this computer.`);
  console.log(`  ${paint(2, attackCode(p.attack, p.length))}\n`);
}

function summary() {
  const count = (/** @type {number} */ n, /** @type {string} */ word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
  if (files) console.log(`Read ${count(targets.length, 'regex').replace('regexs', 'regexes')} in ${count(files, 'file')}. ${problems.length ? `${problems.length} can freeze.` : 'I found no way to freeze them.'}`);
  else if (!problems.length && !unsure.length) console.log('I found no way to freeze it.');
  for (const u of unsure) console.log(`Not sure about ${u.file ? `${u.file}:${u.line}` : 'this one'}: ${u.reason}.`);
  if (dynamic) console.log(`Skipped ${dynamic} built while the program runs. If a user can type into those, that's worse.`);
}

/** @param {string} path @param {boolean} asked */
function read(path, asked) {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || (entry.isDirectory() && SKIP.has(entry.name))) continue;
      if (entry.isDirectory() || (CODE.test(entry.name) && !/\.min\./.test(entry.name))) read(join(path, entry.name), false);
    }
    return;
  }
  if (!asked && stat.size > 2_000_000) return;
  const { found, dynamic: more } = extract(readFileSync(path, 'utf8'));
  files++;
  dynamic += more;
  const file = (relative(process.cwd(), path) || path).split(sep).join('/');
  for (const { source, flags, line, column } of found) targets.push({ file, line, column, source, flags });
}

/** @param {string} path */
function exists(path) {
  try {
    return !!statSync(path);
  } catch {
    return false;
  }
}

/** @param {string} message @returns {never} */
function stop(message) {
  console.error(message);
  process.exit(2);
}
