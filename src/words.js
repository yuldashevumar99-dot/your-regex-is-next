/** @typedef {import('./check.js').Attack} Attack */
/** @typedef {import('./check.js').Problem} Problem */

/** The attack as a line of JavaScript somebody can paste. @param {Attack} attack @param {number} length */
export function attackCode({ prefix, pump, suffix }, length) {
  let rounds = Math.max(1, Math.round((length - prefix.length - suffix.length) / pump.length));
  // "a" + "a".repeat(27) says the same as "a".repeat(28).
  const same = (/** @type {string} */ text) => pump.length === 1 && [...text].every((c) => c === pump);
  if (same(prefix)) (rounds += prefix.length), (prefix = '');
  if (same(suffix)) (rounds += suffix.length), (suffix = '');
  return [prefix && quote(prefix), `${quote(pump)}.repeat(${rounds})`, suffix && quote(suffix)].filter(Boolean).join(' + ');
}

/** @param {string} s */
const quote = (s) => JSON.stringify(s).replace(/[\x7f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** What happens if the text gets a bit longer. @param {Pick<Problem, 'degree' | 'factor' | 'length'>} problem */
export function waitText({ degree, factor, length }) {
  if (degree !== Infinity) return `Twice as many: ${duration(2 ** degree)}.`;
  // Pick a round number of characters that takes at least an hour.
  const more = Math.ceil((length + Math.log(3600) / Math.log(factor)) / 5) * 5;
  return `${more}: ${duration(factor ** (more - length))}.`;
}

/** @param {number} seconds */
export function duration(seconds) {
  /** @type {[number, string][]} */
  const units = [[60, 'second'], [60, 'minute'], [24, 'hour'], [365, 'day'], [Infinity, 'year']];
  let value = seconds;
  for (const [size, name] of units) {
    if (value < size) {
      if (value > 13.8e9 && name === 'year') return 'longer than the universe has existed';
      const n = value < 10 && value % 1 > 0.05 ? Number(value.toFixed(1)) : Math.round(value);
      return `${n.toLocaleString('en')} ${name}${n === 1 ? '' : 's'}`;
    }
    value /= size;
  }
  return '';
}
