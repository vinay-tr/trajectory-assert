// A deliberately small YAML reader: the subset people write in rules files.
// Supported: block maps and lists, one-line flow lists/maps, plain and quoted scalars,
// `|` and `|-` block text, comments. Everything else is a loud error, never a guess:
// a rule that is silently misread is worse than one that does not load.
import { InputError } from './errors.js';

const ESCAPES = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', 0: '\0', ' ': ' ' };

export function parseYaml(text) {
  const raw = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let pos = 0;

  const fail = (msg, line = pos) => {
    throw new InputError(`YAML line ${line + 1}: ${msg}`);
  };

  /** Move to the next line that has content; return its indent, or -1 at the end. */
  function peek() {
    while (pos < raw.length) {
      const line = raw[pos];
      if (/^\s*(#.*)?$/.test(line)) pos++;
      else if (/^ *\t/.test(line)) fail('tab used for indentation; use spaces');
      else return line.length - line.trimStart().length;
    }
    return -1;
  }

  /** Read one inline value from `s` at `i`. Returns [value, nextIndex]. */
  function inline(s, i, inFlow) {
    const skip = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
    skip();
    const c = s[i];
    if (c === "'") {
      let out = '';
      for (i++; ; i++) {
        if (i >= s.length) fail('unterminated single-quoted string (it must end on the same line)');
        if (s[i] !== "'") out += s[i];
        else if (s[i + 1] === "'") { out += "'"; i++; } else return [out, i + 1];
      }
    }
    if (c === '"') {
      let out = '';
      for (i++; ; i++) {
        if (i >= s.length) fail('unterminated double-quoted string (it must end on the same line)');
        if (s[i] === '"') return [out, i + 1];
        if (s[i] !== '\\') { out += s[i]; continue; }
        const e = s[++i];
        const hex = { x: 2, u: 4 }[e];
        if (hex) {
          const digits = s.slice(i + 1, i + 1 + hex);
          if (!new RegExp(`^[0-9a-fA-F]{${hex}}$`).test(digits)) fail(`bad \\${e} escape`);
          out += String.fromCharCode(parseInt(digits, 16));
          i += hex;
        } else if (e !== undefined && Object.hasOwn(ESCAPES, e)) out += ESCAPES[e];
        else fail(`unknown escape \\${e ?? ''} in a double-quoted string; put regexes in 'single quotes'`);
      }
    }
    if (c === '[') {
      const out = [];
      i++;
      for (;;) {
        skip();
        if (s[i] === ']') return [out, i + 1];
        const [v, n] = inline(s, i, true);
        out.push(v);
        i = n;
        skip();
        if (s[i] === ',') i++;
        else if (s[i] !== ']') fail('expected , or ] (a [list] must fit on one line)');
      }
    }
    if (c === '{') {
      const out = {};
      i++;
      for (;;) {
        skip();
        if (s[i] === '}') return [out, i + 1];
        const [k, n] = inline(s, i, true);
        i = n;
        skip();
        if (s[i] !== ':') fail('expected "key: value" inside { } (a {map} must fit on one line)');
        const [v, m] = inline(s, i + 1, true);
        put(out, String(k), v);
        i = m;
        skip();
        if (s[i] === ',') i++;
        else if (s[i] !== '}') fail('expected , or } (a {map} must fit on one line)');
      }
    }
    // Plain scalar.
    const start = i;
    while (i < s.length) {
      if (s[i] === '#' && /\s/.test(s[i - 1] ?? ' ')) break;
      if (s[i] === ':' && (i + 1 >= s.length || /\s/.test(s[i + 1]) || (inFlow && /[,\]}]/.test(s[i + 1])))) {
        if (inFlow) break;
        fail('": " inside an unquoted value; put the value in single quotes');
      }
      if (inFlow && /[,[\]{}]/.test(s[i])) break;
      i++;
    }
    const word = s.slice(start, i).trimEnd();
    checkPlain(word);
    if (inFlow && word === '') fail('empty value inside [ ] or { } (they must also fit on one line)');
    return [scalar(word), i];
  }

  /** Characters YAML gives a meaning to when they come first. */
  function checkPlain(word) {
    if (/^([&*!|>%@`,[\]{}]|[-?:](\s|$))/.test(word)) fail(`unquoted text cannot start with "${word[0]}"; put it in single quotes`);
  }

  function scalar(word) {
    if (word === '' || word === '~' || /^(null|Null|NULL)$/.test(word)) return null;
    if (/^(true|True|TRUE)$/.test(word)) return true;
    if (/^(false|False|FALSE)$/.test(word)) return false;
    if (/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(word)) return Number(word);
    return word;
  }

  function put(map, key, value) {
    if (key === '__proto__') fail('"__proto__" is not a valid key');
    if (Object.hasOwn(map, key)) fail(`duplicate key "${key}"`);
    map[key] = value;
  }

  /** An inline value that must be the rest of the line. */
  function wholeLine(s) {
    const [v, i] = inline(s, 0, false);
    if (!/^(\s*|\s+#.*)$/.test(s.slice(i)) && !(s[i] === '#' && /\s/.test(s[i - 1]))) fail(`unexpected text after value: ${s.slice(i).trim()}`);
    return v;
  }

  /** Split "key: rest". Returns null when the line is not a map entry. */
  function entry(s) {
    if (s[0] === '"' || s[0] === "'") {
      const [k, i] = inline(s, 0, false);
      const m = /^\s*:(?=\s|$)/.exec(s.slice(i));
      return m && [k, s.slice(i + m[0].length)];
    }
    if (/^[[{]/.test(s)) return null;
    const m = /^([^\s#:][^:#]*?)\s*:(?=\s|$)(.*)$/.exec(s);
    if (m) checkPlain(m[1]);
    return m && [m[1], m[2]];
  }

  function blockText(parentIndent, header) {
    const lines = [];
    let indent = -1;
    for (; pos < raw.length; pos++) {
      const line = raw[pos];
      if (line.trim() === '') { lines.push(''); continue; }
      const n = line.length - line.trimStart().length;
      if (indent < 0) indent = n;
      if (n <= parentIndent) break;
      if (n < indent) fail('block text is indented less than its first line');
      lines.push(line.slice(indent));
    }
    while (lines.at(-1) === '') lines.pop();
    return lines.join('\n') + (header === '|' && lines.length ? '\n' : '');
  }

  /** The value after "key:"; `indent` is the indent of the key. */
  function valueAfterKey(rest, indent) {
    const bare = rest.replace(/(^|\s+)#.*$/, '').trim();
    if (bare === '|' || bare === '|-') { pos++; return blockText(indent, bare); }
    if (/^[|>][-+\d]*$/.test(bare)) fail(`block style "${bare}" is not supported; use | or |-`);
    if (bare !== '') {
      const v = wholeLine(rest);
      pos++;
      const next = peek();
      if (next > indent) fail('unexpected indentation (values cannot continue on the next line)');
      return v;
    }
    pos++;
    const next = peek();
    if (next > indent) return block(next);
    if (next === indent && /^-(\s|$)/.test(raw[pos].slice(next))) return block(next);
    return null;
  }

  function block(indent) {
    const first = raw[pos].slice(indent);
    if (/^-(\s|$)/.test(first)) return list(indent);
    if (entry(first)) return map(indent);
    const v = wholeLine(first);
    pos++;
    return v;
  }

  function list(indent) {
    const out = [];
    while (peek() === indent && /^-(\s|$)/.test(raw[pos].slice(indent))) {
      const after = raw[pos].slice(indent + 1);
      const body = after.trimStart();
      if (body === '' || body[0] === '#') { out.push(valueAfterKey('', indent)); continue; }
      if (/^-(\s|$)/.test(body)) fail('a list directly inside a list is not supported');
      if (entry(body)) {
        // "- key: value": blank out the dash and read a map at the inner indent.
        const inner = indent + 1 + (after.length - body.length);
        raw[pos] = ' '.repeat(inner) + body;
        out.push(map(inner));
      } else out.push(valueAfterKey(body, indent));
    }
    return out;
  }

  function map(indent) {
    const out = {};
    while (peek() === indent) {
      const line = raw[pos].slice(indent);
      if (/^-(\s|$)/.test(line)) break;
      const e = entry(line);
      if (!e) fail(`expected "key: value", got: ${line}`);
      if (Object.hasOwn(out, e[0])) fail(`duplicate key "${e[0]}"`);
      put(out, e[0], valueAfterKey(e[1], indent));
    }
    return out;
  }

  if (peek() >= 0 && /^---\s*(#.*)?$/.test(raw[pos])) pos++;
  const top = peek();
  if (top < 0) return null;
  const value = block(top);
  if (peek() >= 0) {
    fail(/^(---|\.\.\.)/.test(raw[pos]) ? 'only one YAML document per file is supported' : 'unexpected indentation');
  }
  return value;
}
