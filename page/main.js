import { build } from '../src/check.js';
import { confirm } from '../src/confirm.js';
import { attackCode, duration } from '../src/words.js';
import { load } from './fire.js';
import { buildWall } from './wall.js';

/** @typedef {import('../src/check.js').Problem} Problem */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const form = /** @type {HTMLFormElement} */ ($('form'));
const regexInput = /** @type {HTMLInputElement} */ ($('regex'));
const flagsInput = /** @type {HTMLInputElement} */ ($('flags'));
const send = /** @type {HTMLButtonElement} */ ($('send'));
const result = $('result');
const wall = buildWall(/** @type {HTMLCanvasElement} */ ($('wall')));

/** @type {{ source: string, flags: string, problem: Problem, lengthFor: (ms: number) => number, timeFor: (length: number) => number } | null} */
let found = null;
let turn = 0; // Goes up with every check, so an old one knows when to stop.
const invitation = $('caption').textContent;

// ---------- the worker ----------

/** @type {Worker | null} */ let worker = null;

/** Asks the worker, and closes it if the answer takes too long. @param {object} job @param {number} limit @returns {Promise<any>} null if it had to be closed. */
function ask(job, limit) {
  worker ??= new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const mine = worker;
  return new Promise((done) => {
    const timer = setTimeout(() => {
      mine.terminate();
      if (worker === mine) worker = null;
      done(null);
    }, limit);
    mine.onmessage = ({ data }) => (clearTimeout(timer), done(data));
    mine.onerror = () => (clearTimeout(timer), done({ error: 'The worker did not start. Is this page open as a file? It needs a server.' }));
    mine.postMessage(job);
  });
}

// ---------- check ----------

form.addEventListener('submit', (event) => {
  event.preventDefault();
  start(true);
});
addEventListener('hashchange', readLink);

/** A link like #/a+/g opens with that regex. */
function readLink() {
  const link = split(decode(location.hash.slice(1)));
  if (!link || (link.source === regexInput.value && link.flags === flagsInput.value && found)) return false;
  regexInput.value = link.source;
  flagsInput.value = link.flags;
  start(true);
  return true;
}

/** @param {boolean} asked Did somebody ask for it? If not, the page shows less and keeps the computer cool. */
async function start(asked) {
  const pasted = split(regexInput.value.trim());
  if (pasted) (regexInput.value = pasted.source), (flagsInput.value = pasted.flags);
  const source = regexInput.value;
  const flags = flagsInput.value.trim();
  const mine = ++turn;
  const old = () => mine !== turn;
  worker?.terminate();
  worker = null;
  found = null;
  send.disabled = true;
  $('caption').textContent = invitation;
  result.setAttribute('aria-busy', 'true');
  if (!source) return show(verdict('Paste a regex first.'));
  show(verdict('Looking for a way in…'));
  if (asked) history.replaceState(null, '', `#${encodeURIComponent(`/${source}/${flags}`)}`);

  const answer = await ask({ job: 'check', source, flags }, 20_000);
  if (old()) return;
  if (!answer) return show(verdict('This one is too big for me. I gave up after 20 seconds.'));
  if (answer.error) return show(verdict('JavaScript can’t read this regex.'), paragraph(answer.error.replace(/^Invalid regular expression: /, '')));
  if (answer.result.verdict === 'unknown') return show(verdict('I’m not sure about this one.'), paragraph(`The reason: ${answer.result.reason}.`));
  if (answer.result.verdict === 'fine') return show(verdict('I found no way to freeze it.'), marked(source, flags, []), paragraph('That isn’t a promise. It means I tried every trick I know.'));

  /** @type {Problem} */ const problem = answer.result;
  const fire = async (/** @type {string} */ text, /** @type {number} */ limit) => (await ask({ job: 'fire', source, flags, text }, limit))?.ms ?? null;
  const proof = await confirm(problem, fire);
  if (old()) return;
  if (!proof) return show(verdict('It looks slow on paper, but your browser gets through it.'), marked(source, flags, problem.spans), paragraph('Even a million characters take less than a second here.'));

  const { degree, factor } = problem;
  const timeFor = (/** @type {number} */ length) => (degree === Infinity ? 1000 * factor ** (length - proof.enough) : 1000 * (length / proof.enough) ** Math.max(degree, 1.5));
  const lengthFor = (/** @type {number} */ ms) => Math.max(1, Math.round(degree === Infinity ? proof.enough + Math.log(ms / 1000) / Math.log(factor) : proof.enough * (ms / 1000) ** (1 / Math.max(degree, 1.5))));
  found = { source, flags, problem, timeFor, lengthFor };

  const times = document.createElement('ol');
  times.className = 'times';
  show(
    verdict(`${count(proof.enough)} characters freeze it for a second.`),
    marked(source, flags, problem.spans),
    attackLine(problem, proof.enough),
    times,
    advice(proof.enough, lengthFor(10)),
  );
  await climb(times, fire, asked ? 3000 : 1300, old);
  if (old()) return;
  result.setAttribute('aria-busy', 'false');
  send.disabled = false;
}

/** Fires longer and longer texts and lets a bar grow for as long as each one really takes. @param {HTMLElement} list @param {(text: string, limit: number) => Promise<number | null>} fire @param {number} limit @param {() => boolean} old */
async function climb(list, fire, limit, old) {
  if (!found) return;
  const { problem, lengthFor, timeFor } = found;
  const done = new Set();
  for (const target of [30, 120, 480, 1900, 7600]) {
    const text = build(problem.attack, lengthFor(target));
    if (done.has(text.length)) continue;
    done.add(text.length);
    const { item, bar, label } = row(list, text.length);
    const begin = performance.now();
    let running = true;
    // One second is a third of the line.
    const grow = (/** @type {number} */ ms) => (bar.style.width = `calc((100% - 9em) * ${Math.min(1, ms / 3000).toFixed(4)})`);
    (function tick() {
      if (!running) return;
      const ms = performance.now() - begin;
      grow(ms);
      if (ms > 150) label.textContent = `${(ms / 1000).toFixed(1)} s`;
      requestAnimationFrame(tick);
    })();
    const ms = await fire(text, limit);
    running = false;
    if (old()) return;
    grow(ms ?? limit);
    label.textContent = ms === null ? `stopped after ${limit / 1000} s` : ms < 995 ? `${ms < 1 ? 'under 1' : Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
    if (ms === null || ms > limit * 0.6) {
      if (ms === null) item.className = 'stuck';
      break;
    }
  }
  const last = Math.max(...done);
  const more = problem.degree === Infinity ? [60_000, 3_600_000, 86_400_000 * 30].map(lengthFor).map((n) => Math.ceil(n / 5) * 5) : [last * 4, last * 16];
  for (const length of new Set(more)) {
    if (length <= last) continue;
    const { item, label } = row(list, length);
    item.className = 'guess';
    label.textContent = duration(timeFor(length) / 1000);
  }
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = 'Lines with a bar were timed in your browser just now. The others are worked out from them.';
  list.after(note);
}

// ---------- the wall ----------

send.addEventListener('click', async () => {
  if (!found) return;
  const { source, flags, problem, lengthFor, timeFor } = found;
  let length = lengthFor(2200);
  let text = build(problem.attack, length);
  while (timeFor(text.length) > 5000 && length > 2) text = build(problem.attack, (length -= problem.attack.pump.length));
  const run = load(source, flags);
  send.disabled = true;
  $('caption').textContent = `Sending ${count(text.length)} characters…`;
  const stuck = await wall.block(() => run(text));
  const seconds = stuck / 1000;
  $('caption').textContent = `Nobody got an answer for ${seconds.toFixed(1)} seconds, because one visitor sent ${count(text.length)} characters. I didn’t fake that: this whole page was stuck in your regex.`;
  send.disabled = false;
});

// ---------- words ----------

/** @param {...Node} nodes */
function show(...nodes) {
  result.replaceChildren(...nodes);
  result.setAttribute('aria-busy', 'false');
}
/** @param {string} text */
function verdict(text) {
  const title = document.createElement('h2');
  title.className = 'verdict';
  title.textContent = text;
  return title;
}
/** @param {string} text */
function paragraph(text) {
  const p = document.createElement('p');
  p.className = 'advice';
  p.textContent = text;
  return p;
}
/** The regex with the loop that gets stuck underlined. @param {string} source @param {string} flags @param {[number, number][]} spans */
function marked(source, flags, spans) {
  const p = document.createElement('p');
  p.className = 'shown';
  const code = document.createElement('code');
  let at = 0;
  code.append('/');
  for (const [from, to] of [...spans].filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0])) {
    if (from < at) continue;
    const mark = document.createElement('mark');
    mark.textContent = source.slice(from, to);
    code.append(source.slice(at, from), mark);
    at = to;
  }
  code.append(source.slice(at), `/${flags}`);
  p.append(code);
  return p;
}
/** @param {Problem} problem @param {number} length */
function attackLine({ attack }, length) {
  const line = document.createElement('p');
  line.className = 'attack';
  const code = document.createElement('code');
  code.textContent = attackCode(attack, length);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'plain';
  copy.textContent = 'Copy the text';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(build(attack, length));
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Your browser said no';
    }
    setTimeout(() => (copy.textContent = 'Copy the text'), 1600);
  });
  line.append('This text does it:', code, copy);
  return line;
}
/** @param {number} enough @param {number} safe */
function advice(enough, safe) {
  return paragraph(enough < 300
    ? `A length limit won’t save it, ${count(enough)} characters are enough. Rewrite it so that each character can be read in only one way.`
    : `The quick fix is to refuse long texts before this regex sees them. ${count(safe)} characters take about 10 ms.`);
}
/** @param {HTMLElement} list @param {number} length */
function row(list, length) {
  const item = document.createElement('li');
  const name = document.createElement('span');
  const word = document.createElement('span');
  word.className = 'word';
  word.textContent = ' characters';
  name.append(count(length), word);
  const track = document.createElement('span');
  track.className = 'track';
  const bar = document.createElement('span');
  bar.className = 'bar';
  const label = document.createElement('span');
  track.append(bar, label);
  item.append(name, track);
  list.append(item);
  return { item, bar, label };
}
/** @param {number} n */
const count = (n) => n.toLocaleString('en');

/** /a+/gi becomes a+ and gi. @param {string} text */
function split(text) {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(text);
  return m && { source: m[1], flags: m[2] };
}
/** @param {string} text */
function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
}

// ---------- the title ----------

/** Stretches each line of the title until it is exactly as wide as the column. */
function fit() {
  const title = /** @type {HTMLElement} */ (document.querySelector('.title'));
  const width = title.clientWidth;
  for (const line of /** @type {NodeListOf<HTMLElement>} */ (title.querySelectorAll('span'))) {
    line.style.fontSize = '';
    let low = 50;
    let high = 150;
    for (let i = 0; i < 9; i++) {
      const middle = (low + high) / 2;
      line.style.fontStretch = `${middle}%`;
      if (line.getBoundingClientRect().width > width) high = middle;
      else low = middle;
    }
    line.style.fontStretch = `${low}%`;
    // The font ends at 150%. What is still missing then comes from the size.
    line.style.fontSize = low > 149 ? `${width / line.getBoundingClientRect().width}em` : '';
  }
}
addEventListener('resize', fit);
document.fonts.load('900 100px Anybody').then(fit);

if (!readLink()) start(false);
