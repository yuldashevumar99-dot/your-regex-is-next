// Would this tool have found the freezes that other people already found?
// For every public npm advisory about a slow regex, it reads the last broken version and the first fixed one.
// "Found" means: it flags a regex that the fix changed or removed.
//
//   npm install --no-save semver
//   node bench/known.mjs            reads bench/advisories.tsv, writes bench/known.tsv
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { check } from '../src/check.js';
import { download, regexesIn } from './tar.mjs';

const semver = createRequire(import.meta.url)('semver');
const LIST = new URL('advisories.tsv', import.meta.url);
const LONGEST = 100_000;

if (!existsSync(LIST)) {
  const rows = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/advisories?ecosystem=npm&type=reviewed&cwes=1333&per_page=100&page=${page}`;
    const list = await download(url, true);
    for (const a of list) for (const v of a.vulnerabilities) {
      if (!a.withdrawn_at && v.package.ecosystem === 'npm') rows.push([a.ghsa_id, a.cve_id ?? '-', v.package.name, v.vulnerable_version_range, v.first_patched_version ?? '-', a.severity, a.published_at.slice(0, 10)].join('\t'));
    }
    if (list.length < 100) break;
  }
  writeFileSync(LIST, `${rows.join('\n')}\n`);
}

/** @type {Map<string, number | null>} How many characters a regex needs, or null if it's fine. */
const known = new Map();
const need = (/** @type {string} */ key) => {
  let length = known.get(key);
  if (length === undefined) {
    const cut = key.indexOf('/');
    const result = check(key.slice(cut + 1), key.slice(0, cut));
    known.set(key, (length = 'attack' in result && result.length <= LONGEST ? result.length : null));
  }
  return length;
};

const out = [['advisory', 'cve', 'package', 'broken', 'fixed', 'regexes the fix changed', 'result', 'characters'].join('\t')];
/** @type {Record<string, number>} */ const count = {};
for (const line of readFileSync(LIST, 'utf8').trim().split(/\r?\n/)) {
  const [advisory, cve, name, range, patched] = line.split('\t');
  if (patched === '-') continue;
  let broken = '-';
  let fixed = '-';
  let changed = 0;
  let result = 'not on npm any more';
  let characters = '';
  try {
    const meta = await download(`https://registry.npmjs.org/${name.replace('/', '%2F')}`, true);
    const versions = Object.keys(meta?.versions ?? {}).filter((v) => semver.valid(v));
    const affected = range.replace(/, /g, ' ').replace(/^= /, '');
    broken = versions.filter((v) => semver.satisfies(v, affected, { includePrerelease: true }) && semver.lt(v, patched)).sort(semver.rcompare)[0] ?? '-';
    fixed = versions.includes(patched) ? patched : versions.filter((v) => semver.gte(v, patched)).sort(semver.compare)[0] ?? '-';
    if (broken !== '-' && fixed !== '-') {
      const before = await regexesIn(meta.versions[broken].dist.tarball);
      const after = await regexesIn(meta.versions[fixed].dist.tarball);
      const gone = [...before.keys()].filter((key) => !after.has(key));
      const slow = gone.map(need).filter((n) => n !== null).sort((a, b) => a - b);
      changed = gone.length;
      characters = slow.length ? String(slow[0]) : '';
      result = slow.length ? 'found' : changed ? 'not found' : 'the fix changed no written regex';
    }
  } catch (error) {
    result = `error: ${/** @type {Error} */ (error).message}`;
  }
  count[result] = (count[result] ?? 0) + 1;
  out.push([advisory, cve, name, broken, fixed, changed, result, characters].join('\t'));
}
writeFileSync(new URL('known.tsv', import.meta.url), `${out.join('\n')}\n`);
console.log(count);
