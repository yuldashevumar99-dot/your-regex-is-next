// Asks this tool and recheck about the same random regexes, and counts how often they agree.
//
//   npm install --no-save recheck
//   node bench/compare.mjs node_modules 1000
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { check } from '../src/check.js';
import { extract } from '../src/extract.js';

const { check: recheck } = createRequire(import.meta.url)('recheck');
const [folder = 'node_modules', amount = '1000'] = process.argv.slice(2);

const all = new Set();
for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/(?<!\.min)\.[cm]?js$/.test(entry.name)) continue;
  for (const { source, flags } of extract(readFileSync(join(entry.parentPath, entry.name), 'utf8')).found) {
    if (/[*+{]/.test(source)) all.add(`${flags.replace(/[gyd]/g, '')}/${source}`); // Without a loop there is nothing to check.
  }
}

let seed = 20270101;
const roll = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const sample = [...all].sort().map((key) => /** @type {const} */ ([roll(), key])).sort((a, b) => a[0] - b[0]).slice(0, Number(amount));
/** @type {Record<string, number>} */ const count = {};
for (const [, key] of sample) {
  const cut = key.indexOf('/');
  const [source, flags] = [key.slice(cut + 1), key.slice(0, cut)];
  const { verdict } = check(source, flags);
  const { status } = await recheck(source, flags, { timeout: 5000 });
  const mine = verdict === 'fine' || verdict === 'unknown' ? verdict : 'slow';
  const theirs = status === 'safe' ? 'fine' : status === 'vulnerable' ? 'slow' : 'unknown';
  const answer = mine === theirs ? `both say ${mine}` : `this tool: ${mine}, recheck: ${theirs}`;
  count[answer] = (count[answer] ?? 0) + 1;
  if (mine !== theirs) console.log(`${answer}  /${source.slice(0, 120)}/${flags}`);
}
console.log(`${sample.length} of ${all.size} regexes`, count);
process.exit(0); // recheck leaves something running.
