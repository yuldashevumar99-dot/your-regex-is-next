/**
 * Gets a regex ready to run on a text.
 * @param {string} source @param {string} flags @returns {(text: string) => unknown}
 */
export function load(source, flags) {
  const regex = new RegExp(source, flags);
  const run = flags.includes('g')
    ? (/** @type {string} */ text) => text.replace(regex, '')
    : (/** @type {string} */ text) => ((regex.lastIndex = 0), regex.test(text));
  // Browsers only compile a regex for real once they have seen it a few times. A server has.
  for (let i = 0; i < 3; i++) run('');
  return run;
}
