// Downloads packages from npm and reads them without unpacking or running anything.
import { gunzipSync } from 'node:zlib';
import { extract } from '../src/extract.js';

/** @param {string} url @param {boolean} [json] */
export async function download(url, json) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      return json ? await response.json() : Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((done) => setTimeout(done, 700 * 2 ** attempt));
    }
  }
}

/** @param {Buffer} bytes @returns {Generator<[string, Buffer]>} */
export function* files(bytes) {
  let long = '';
  for (let at = 0; at + 512 <= bytes.length && bytes[at]; ) {
    const text = (/** @type {number} */ from, /** @type {number} */ to) => bytes.toString('utf8', at + from, at + to).replace(/\0.*/s, '');
    const size = parseInt(text(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(bytes[at + 156] || 48);
    const folder = text(257, 262) === 'ustar' ? text(345, 500) : '';
    const body = bytes.subarray(at + 512, at + 512 + size);
    const name = long || (folder ? `${folder}/` : '') + text(0, 100);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') long = body.toString('utf8').replace(/\0.*/s, '');
    else if (type === 'x') long = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? '';
    else {
      long = '';
      if (type === '0') yield [name.replace(/^[^/]+\//, ''), body];
    }
  }
}

/** Every different regex in a package, as "flags/source". @param {string} tarball @returns {Promise<Map<string, string>>} */
export async function regexesIn(tarball) {
  const found = new Map();
  for (const [name, body] of files(gunzipSync(await download(tarball)))) {
    if (!/\.[cm]?[jt]sx?$/.test(name) || /\.d\.[cm]?ts$|[.-]min\.[cm]?js$|(?:^|\/)(?:tests?|__tests__|specs?|node_modules)\//i.test(name) || body.length > 3e6) continue;
    for (const { source, flags, line } of extract(body.toString('utf8')).found) {
      const key = `${flags.replace(/[yd]/g, '')}/${source}`;
      if (!found.has(key)) found.set(key, `${name}:${line}`);
    }
  }
  return found;
}
