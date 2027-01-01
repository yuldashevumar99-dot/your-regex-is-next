import vm from 'node:vm';

/** Runs regexes in the real engine with a stopwatch, and pulls the plug when it takes too long. */
export function gun() {
  const context = vm.createContext({});
  const once = new vm.Script('regex.lastIndex = 0; regex.test(text)');
  const all = new vm.Script('text.replace(regex, "")');
  return (/** @type {string} */ source, /** @type {string} */ flags) => {
    context.regex = new RegExp(source, flags);
    const script = flags.includes('g') ? all : once;
    // The engine only compiles a regex for real once it has seen it a few times. A server has.
    context.text = '';
    for (let i = 0; i < 3; i++) script.runInContext(context);
    return (/** @type {string} */ text, /** @type {number} */ limit) => {
      context.text = text;
      const begin = performance.now();
      try {
        script.runInContext(context, { timeout: Math.ceil(limit) });
        return performance.now() - begin;
      } catch (error) {
        if (/** @type {{ code?: string }} */ (error).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return null;
        throw error;
      }
    };
  };
}
