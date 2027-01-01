// A wall of star tiles. Every star is a visitor and turns when the server answers.
// It is drawn on the main thread on purpose: when a regex blocks the page, the wall really stops.

const SIZE = 108; // The shapes below are drawn for tiles of this size.
const STAR = new Path2D('M51.5 0L36.4 15.1L36.4 36.4L15.1 36.4L0 51.5L-15.1 36.4L-36.4 36.4L-36.4 15.1L-51.5 0L-36.4 -15.1L-36.4 -36.4L-15.1 -36.4L0 -51.5L15.1 -36.4L36.4 -36.4L36.4 -15.1Z');
const LINE = new Path2D('M44.3 0L31.3 13L31.3 31.3L13 31.3L0 44.3L-13 31.3L-31.3 31.3L-31.3 13L-44.3 0L-31.3 -13L-31.3 -31.3L-13 -31.3L0 -44.3L13 -31.3L31.3 -31.3L31.3 -13Z');
const FLOWER = new Path2D('M31.4 13L17.1 17.1L13 31.4L0 24.2L-13 31.4L-17.1 17.1L-31.4 13L-24.2 0L-31.4 -13L-17.1 -17.1L-13 -31.4L0 -24.2L13 -31.4L17.1 -17.1L31.4 -13L24.2 0Z');
const PETALS = new Path2D('M6.5 2.7Q13.6 13.4 26.2 10.8Q19.1 .1 6.5 2.7ZM2.7 6.5Q.1 19.1 10.8 26.2Q13.4 13.6 2.7 6.5ZM-2.7 6.5Q-13.4 13.6 -10.8 26.2Q-.1 19.1 -2.7 6.5ZM-6.5 2.7Q-19.1 .1 -26.2 10.8Q-13.6 13.4 -6.5 2.7ZM-6.5 -2.7Q-13.6 -13.4 -26.2 -10.8Q-19.1 -.1 -6.5 -2.7ZM-2.7 -6.5Q-.1 -19.1 -10.8 -26.2Q-13.4 -13.6 -2.7 -6.5ZM2.7 -6.5Q13.4 -13.6 10.8 -26.2Q.1 -19.1 2.7 -6.5ZM6.5 -2.7Q19.1 -.1 26.2 -10.8Q13.6 -13.4 6.5 -2.7Z');
const CROSS = new Path2D('M0 -50.2L-14.7 -35.5L-14.7 -14.7L-35.5 -14.7L-50.2 0L-35.5 14.7L-14.7 14.7L-14.7 35.5L0 50.2L14.7 35.5L14.7 14.7L35.5 14.7L50.2 0L35.5 -14.7L14.7 -14.7L14.7 -35.5Z');
const CROSS_LINE = new Path2D('M0 -40L-11.7 -28.3L-11.7 -11.7L-28.3 -11.7L-40 0L-28.3 11.7L-11.7 11.7L-11.7 28.3L0 40L11.7 28.3L11.7 11.7L28.3 11.7L40 0L28.3 -11.7L11.7 -11.7L11.7 -28.3Z');
const CROSS_PETALS = new Path2D('M2.1 2.1Q2.1 13.4 13.4 13.4Q13.4 2.1 2.1 2.1ZM-2.1 2.1Q-13.4 2.1 -13.4 13.4Q-2.1 13.4 -2.1 2.1ZM-2.1 -2.1Q-2.1 -13.4 -13.4 -13.4Q-13.4 -2.1 -2.1 -2.1ZM2.1 -2.1Q13.4 -2.1 13.4 -13.4Q2.1 -13.4 2.1 -2.1Z');
const BLUES = ['#1C2B7A', '#22338A', '#1A2873', '#263A97', '#17246B'];
const GREENS = ['#118A83', '#0D7F79', '#0B7570', '#096661'];
const TURN = 700; // Milliseconds for one answer.

/** @param {HTMLCanvasElement} canvas */
export function buildWall(canvas) {
  const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  /** @typedef {{ x: number, y: number, color: string, turn: number }} Star turn: when it began to turn, 0 if it isn't turning. */
  /** @type {Star[]} */ let stars = [];
  /** @type {{ x: number, y: number, color: string }[]} */ let crosses = [];
  let scale = 1;
  let next = 0;
  let rush = false;
  let visible = true;

  function measure() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const sharp = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * sharp);
    canvas.height = Math.round(height * sharp);
    const size = Math.max(72, Math.min(116, width / 5));
    scale = (size / SIZE) * sharp;
    // The same wall every time. Tiles are cut off at the edges, like on a real one.
    let seed = 7;
    const pick = (/** @type {string[]} */ list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
    const columns = Math.ceil(width / size) + 1;
    const rows = Math.ceil(height / size) + 1;
    const left = ((width - (columns - 1) * size) / 2) * sharp;
    const top = ((height - (rows - 1) * size) / 2) * sharp;
    stars = [];
    crosses = [];
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      stars.push({ x: left + column * size * sharp, y: top + row * size * sharp, color: pick(BLUES), turn: 0 });
    }
    for (let row = -1; row < rows; row++) for (let column = -1; column < columns; column++) {
      crosses.push({ x: left + (column + 0.5) * size * sharp, y: top + (row + 0.5) * size * sharp, color: pick(GREENS) });
    }
    stars[Math.min(rows - 2, Math.max(1, Math.floor(rows * 0.45))) * columns + Math.floor(columns * 0.58)].color = '';
    draw(performance.now());
  }

  /** @param {number} now */
  function draw(now) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = '#DDE3EA';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const { x, y, color } of crosses) {
      context.setTransform(scale, 0, 0, scale, x, y);
      fill(CROSS, color);
      stroke(CROSS_LINE, 'rgba(238, 241, 243, .55)', 1.1);
      fill(CROSS_PETALS, 'rgba(238, 241, 243, .92)');
      dot(3.4, '#C98A10');
    }
    for (const star of stars) {
      const part = star.turn ? Math.min(1, Math.max(0, (now - star.turn) / TURN)) : 0;
      if (part === 1) star.turn = 0;
      // A star with eight points looks the same after an eighth of a turn. Only on the way there it doesn't fit.
      const angle = (part === 1 ? 0 : part < 0.5 ? 2 * part * part : 1 - 2 * (1 - part) ** 2) * (Math.PI / 4);
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      const orange = !star.color;
      context.setTransform(cos, sin, -sin, cos, star.x, star.y);
      fill(STAR, star.color || '#D9930F');
      stroke(LINE, orange ? 'rgba(28, 43, 122, .6)' : 'rgba(238, 241, 243, .75)', 1.3);
      fill(FLOWER, orange ? '#1C2B7A' : '#EEF1F3');
      fill(PETALS, orange ? '#D9930F' : '#1C2B7A');
      dot(6.2, orange ? '#EEF1F3' : '#C98A10');
      dot(2.4, orange ? '#1C2B7A' : '#EEF1F3');
    }
  }
  const fill = (/** @type {Path2D} */ path, /** @type {string} */ color) => ((context.fillStyle = color), context.fill(path));
  const stroke = (/** @type {Path2D} */ path, /** @type {string} */ color, /** @type {number} */ width) => ((context.strokeStyle = color), (context.lineWidth = width), context.stroke(path));
  const dot = (/** @type {number} */ radius, /** @type {string} */ color) => (context.beginPath(), context.arc(0, 0, radius, 0, 7), (context.fillStyle = color), context.fill());

  function frame() {
    if (!visible || calm.matches) return;
    const now = performance.now();
    while (now >= next) {
      const waiting = stars.filter((star) => !star.turn && star.color);
      const star = waiting[Math.floor(Math.random() * waiting.length)];
      if (star) star.turn = now;
      next = Math.max(next, now - 100) + (rush ? 9 : 2600 / stars.length);
    }
    draw(now);
    requestAnimationFrame(frame);
  }
  function wake() {
    next = performance.now();
    requestAnimationFrame(frame);
  }

  new ResizeObserver(measure).observe(canvas);
  new IntersectionObserver(([entry]) => {
    const before = visible;
    visible = entry.isIntersecting;
    if (visible && !before) wake();
  }).observe(canvas);
  calm.addEventListener('change', wake);
  measure();
  wake();

  return {
    /** Lets everybody ask at once, then blocks the page with this job. @param {() => unknown} job @returns {Promise<number>} How long it was stuck, in milliseconds. */
    async block(job) {
      rush = !calm.matches;
      if (rush) await new Promise((done) => setTimeout(done, 420));
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      const begin = performance.now();
      job();
      const stuck = performance.now() - begin;
      for (const star of stars) if (star.turn) star.turn += stuck; // Go on turning from where they got stuck.
      next = performance.now();
      rush = false;
      return stuck;
    },
  };
}
