// Everything heavy happens here, so the page can pull the plug by closing this worker.
import { check } from '../src/check.js';
import { load } from './fire.js';

let key = '';
/** @type {(text: string) => unknown} */ let run = () => 0;

onmessage = ({ data: { job, source, flags, text } }) => {
  try {
    if (job === 'check') return postMessage({ result: check(source, flags) });
    if (key !== `/${source}/${flags}`) (run = load(source, flags)), (key = `/${source}/${flags}`);
    const begin = performance.now();
    run(text);
    postMessage({ ms: performance.now() - begin });
  } catch (error) {
    postMessage({ error: String(/** @type {Error} */ (error).message) });
  }
};
