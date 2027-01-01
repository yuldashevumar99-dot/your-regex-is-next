/**
 * @typedef {{ source: string, flags: string, line: number, column: number, index: number }} Found
 */

const BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'await', 'yield']);
const BEFORE_PAREN = new Set(['if', 'while', 'for', 'with']);

/**
 * Finds the regexes in JavaScript or TypeScript code: /literals/ and RegExp('strings').
 * It reads the code piece by piece, because in JavaScript a slash can start a regex, a comment,
 * a division or the end of a tag, and only the piece before it tells you which.
 * @param {string} code @returns {{ found: Found[], dynamic: number }} dynamic: built while the program runs, so nobody can check them here.
 */
export function extract(code) {
  /** @type {Found[]} */ const found = [];
  /** @type {boolean[]} */ const parens = [];
  /** @type {number[]} */ const templates = [];
  let dynamic = 0;
  let braces = 0;
  let at = code.startsWith('#!') ? endOfLine(code, 0) : 0;
  let last = ''; // The piece before this one: a keyword, a sign, or 'value' for anything you could divide.
  let line = 1;
  let lineStart = 0;

  while (at < code.length) {
    const c = code[at];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { at++; continue; }
    if (c === '/' && code[at + 1] === '/') { at = endOfLine(code, at); continue; }
    if (c === '/' && code[at + 1] === '*') {
      const end = code.indexOf('*/', at + 2);
      at = end < 0 ? code.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") { at = string(code, at).end; last = 'value'; continue; }
    if (c === '`') { at = template(at + 1); last = afterTemplate(); continue; }
    if (/[\w$]|[^\0-\x7f]/.test(c)) {
      const from = at;
      while (at < code.length && /[\w$]|[^\0-\x7f]/.test(code[at])) at++;
      const word = code.slice(from, at);
      if (word === 'RegExp' && last !== '.') constructor(from);
      last = last !== '.' && (BEFORE_REGEX.has(word) || BEFORE_PAREN.has(word)) ? word : 'value';
      continue;
    }
    if (c === '/') {
      const literal = slashStartsRegex(last, at) ? regexAt(at) : null;
      if (literal) {
        found.push({ ...literal, ...place(at) });
        at = literal.end;
        last = 'value';
      } else {
        at++;
        last = '/';
      }
      continue;
    }
    if (c === '(') parens.push(BEFORE_PAREN.has(last));
    if (c === '{') braces++;
    if (c === '}') {
      if (templates.length && templates[templates.length - 1] === braces) {
        templates.pop();
        at = template(at + 1);
        last = afterTemplate();
        continue;
      }
      braces--;
    }
    // After "if (x)" a slash starts a regex. After "f(x)" it divides.
    last = c === ')' ? (parens.pop() ? ';' : 'value') : c === ']' ? 'value' : (c === '+' || c === '-') && code[at + 1] === c && last === 'value' ? (at++, 'value') : c;
    at++;
  }
  return { found, dynamic };

  /** @param {string} before @param {number} i */
  function slashStartsRegex(before, i) {
    const endsTag = code[i + 1] === '>'; // <br />
    const closesTag = before === '<'; // </div>
    return before !== 'value' && !endsTag && !closesTag;
  }

  /** @param {number} from */
  function regexAt(from) {
    let i = from + 1;
    let inClass = false;
    for (; i < code.length; i++) {
      const c = code[i];
      if (c === '\n' || c === '\r') return null;
      if (c === '\\') i++;
      else if (inClass) inClass = c !== ']';
      else if (c === '[') inClass = true;
      else if (c === '/') break;
    }
    if (code[i] !== '/') return null;
    const source = code.slice(from + 1, i);
    const flags = /^[a-z]*/i.exec(code.slice(i + 1, i + 12))?.[0] ?? '';
    return valid(source, flags) ? { source, flags, end: i + 1 + flags.length } : null;
  }

  /** Reads template text until the closing backtick or the next ${. @param {number} i */
  function template(i) {
    for (; i < code.length; i++) {
      if (code[i] === '\\') i++;
      else if (code[i] === '`') return i + 1;
      else if (code[i] === '$' && code[i + 1] === '{') {
        templates.push(braces);
        return i + 2;
      }
    }
    return i;
  }

  /** Code goes on either after the closing backtick or inside ${, where a slash starts a regex. */
  function afterTemplate() {
    return code[at - 1] === '{' ? '{' : 'value';
  }

  /** RegExp( was just read. @param {number} from */
  function constructor(from) {
    let i = skipSpace(code, at);
    if (code[i] !== '(') return;
    i = skipSpace(code, i + 1);
    const first = stringLike(i);
    if (!first) {
      // RegExp(/literal/) is found as a literal anyway.
      if (code[i] !== '/' && code[i] !== ')') dynamic++;
      return;
    }
    i = skipSpace(code, first.end);
    let flags = '';
    if (code[i] === ',') {
      const second = stringLike(skipSpace(code, i + 1));
      if (second) (flags = second.text), (i = skipSpace(code, second.end));
      else return void dynamic++;
    }
    if (code[i] === ',') i = skipSpace(code, i + 1);
    if (code[i] !== ')') return void dynamic++;
    if (valid(first.text, flags)) found.push({ source: first.text, flags, ...place(from) });
  }

  /** A plain string, or a template with nothing filled in. @param {number} i */
  function stringLike(i) {
    if (code[i] === '"' || code[i] === "'") return string(code, i);
    const raw = code.startsWith('String.raw', i);
    const open = raw ? i + 10 : i;
    if (code[open] !== '`') return null;
    let end = open + 1;
    while (end < code.length && code[end] !== '`') {
      if (code[end] === '$' && code[end + 1] === '{') return null;
      end += code[end] === '\\' ? 2 : 1;
    }
    const body = code.slice(open + 1, end);
    return { text: raw ? body : unescape(body), end: end + 1 };
  }

  /** Line and column, counted on from the last regex. @param {number} index */
  function place(index) {
    for (let next; (next = code.indexOf('\n', lineStart)) >= 0 && next < index; line++) lineStart = next + 1;
    return { index, line, column: index - lineStart + 1 };
  }
}

/** @param {string} source @param {string} flags */
function valid(source, flags) {
  try {
    return source !== '' && !!new RegExp(source, flags);
  } catch {
    return false;
  }
}

/** @param {string} code @param {number} i */
function endOfLine(code, i) {
  const end = code.indexOf('\n', i);
  return end < 0 ? code.length : end;
}

/** @param {string} code @param {number} i */
function skipSpace(code, i) {
  for (;;) {
    while (/\s/.test(code[i] ?? '')) i++;
    if (code.startsWith('//', i)) i = endOfLine(code, i);
    else if (code.startsWith('/*', i)) i = Math.max(i + 2, code.indexOf('*/', i + 2) + 2);
    else return i;
  }
}

/** An open quote ends at the end of the line, so one apostrophe in some text can't swallow the file. @param {string} code @param {number} from */
function string(code, from) {
  let i = from + 1;
  while (i < code.length && code[i] !== code[from] && code[i] !== '\n') i += code[i] === '\\' ? (code[i + 1] === '\r' ? 3 : 2) : 1;
  return { text: unescape(code.slice(from + 1, i)), end: code[i] === code[from] ? i + 1 : i };
}

/** @param {string} text */
function unescape(text) {
  /** @type {Record<string, string>} */
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', '\n': '' };
  return text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\}|(\r\n|[^]))/gi, (_, x, u, long, one) =>
    one !== undefined ? simple[one] ?? (one === '\r\n' ? '' : one) : String.fromCodePoint(Math.min(0x10ffff, parseInt(x ?? u ?? long, 16))));
}
