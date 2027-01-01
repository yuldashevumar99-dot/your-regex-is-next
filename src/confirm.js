import { build } from './check.js';

/** @typedef {import('./check.js').Problem} Problem */

const LONGEST = 1_000_000;

/**
 * Counting steps is a theory. This is the proof: fire the text at the real engine and take the time.
 *
 * @param {Problem} problem
 * @param {(text: string, limit: number) => number | null | Promise<number | null>} fire
 *   Runs the regex once and returns the milliseconds, or null if it had to be killed.
 * @param {number} [goal] How long counts as frozen, in milliseconds.
 * @returns {Promise<{ length: number, ms: number, enough: number } | null>}
 *   A text of `length` characters took `ms`. `enough` characters reach the goal. Null if nothing shorter than a million does.
 */
export async function confirm(problem, fire, goal = 1000) {
  const { attack, degree, factor } = problem;
  /** How many characters change the time from one value to another? */
  const stretch = (/** @type {number} */ length, /** @type {number} */ times) =>
    degree === Infinity ? length + Math.log(times) / Math.log(factor) : length * times ** (1 / Math.max(degree, 1.5));

  const shortest = attack.prefix.length + attack.pump.length + attack.suffix.length;
  let length = stretch(problem.length, 0.35); // A third of a second is enough to work out the rest.
  let killed = Infinity; // The shortest text that had to be stopped.
  let back = 1;
  /** @type {{ length: number, ms: number } | null} */
  let best = null;
  for (let i = 0; i < 12; i++) {
    if (length >= killed || (best && length <= best.length)) length = Math.floor(((best?.length ?? shortest) + Math.min(killed, 2 * length)) / 2);
    const text = build(attack, Math.min(LONGEST, Math.max(shortest, Math.round(length))));
    if (text.length >= killed || (best && text.length <= best.length)) break; // No text fits in between.
    const ms = await fire(text, goal * 2);
    if (ms === null) {
      killed = text.length;
      length = stretch(killed, 1 / 8 ** back);
      back *= 2;
      continue;
    }
    if (!best || ms > best.ms) best = { length: text.length, ms };
    if (ms >= goal * 0.25 || text.length >= LONGEST) break;
    length = stretch(text.length, Math.min(64, (goal * 0.5) / Math.max(ms, 0.1)));
  }
  if (killed === Infinity && (!best || best.ms < goal * 0.1)) return null; // It never got slow. Some loops just end.
  best ??= { length: killed, ms: goal * 2 };
  const enough = Math.min(killed, Math.max(1, Math.round(stretch(best.length, goal / best.ms))));
  return enough > LONGEST ? null : { ...best, enough };
}
