import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseYaml } from '../src/yaml.js';

const cases = {
  'maps, lists, comments': ['# top\na: 1 # one\nb:\n  - x\n  - y # why\n\nc:\n- z\n', { a: 1, b: ['x', 'y'], c: ['z'] }],
  'list of maps': ['rules:\n  - id: a\n    type: b\n\n  - id: c\n    type: d\n', { rules: [{ id: 'a', type: 'b' }, { id: 'c', type: 'd' }] }],
  'map under a list key': ['- a:\n    b: 1\n  c: 2\n', [{ a: { b: 1 }, c: 2 }]],
  'single quotes keep backslashes': ["p: 'git\\s+push # not a comment: ok'\n", { p: 'git\\s+push # not a comment: ok' }],
  'doubled single quote': ["p: 'it''s'\n", { p: "it's" }],
  'double quote escapes': ['p: "a\\n\\"b\\" \\\\d \\u0041"\n', { p: 'a\n"b" \\d A' }],
  'flow values': ["{a: [1, 'x, y', z], b: {c: true}}\n", { a: [1, 'x, y', 'z'], b: { c: true } }],
  'empty flow values': ['a: []\nb: {}\n', { a: [], b: {} }],
  'plain scalars': ['a: true\nb: null\nc: ~\nd: no\ne: -1.5\nf: 1.2.3\ng: a#b\nh: http://x\ni:\n', { a: true, b: null, c: null, d: 'no', e: -1.5, f: '1.2.3', g: 'a#b', h: 'http://x', i: null }],
  'block text': ['a: |\n  one\n    two\n\n  three\nb: |-\n  x\n', { a: 'one\n  two\n\nthree\n', b: 'x' }],
  'document marker, BOM and CRLF': ['\uFEFF---\r\na: 1\r\nb: x\r\n', { a: 1, b: 'x' }],
  'quoted keys': ['"a b": 1\n\'c\': 2\n', { 'a b': 1, c: 2 }],
  empty: ['# nothing\n', null],
};
for (const [name, [text, want]] of Object.entries(cases)) {
  test(`yaml: ${name}`, () => assert.deepEqual(parseYaml(text), want));
}

const errors = {
  'regex in double quotes': ['p: "git\\s+push"', /line 1: unknown escape \\s.*single quotes/],
  'duplicate key': ['a: 1\na: 2', /line 2: duplicate key "a"/],
  'tab indentation': ['a:\n\tb: 1', /line 2: tab/],
  'unquoted glob that is really an alias': ['a: *.lock', /cannot start with "\*"/],
  'unquoted glob in a list': ['a: [**/x]', /cannot start with "\*"/],
  anchor: ['a: &x 1', /cannot start with "&"/],
  'folded text': ['a: >\n  b', /not supported/],
  'second document': ['a: 1\n---\nb: 2', /line 2/],
  'multi-line flow list': ['a: [1,\n  2]', /one line/],
  'multi-line plain value': ['a: one\n  two', /line 2/],
  'colon in plain value': ['a: b: c', /single quotes/],
  'unterminated quote': ["a: 'b", /unterminated/],
  'text after quote': ["a: 'b' c", /unexpected text/],
  'bad indentation': ['a:\n    b: 1\n  c: 2', /line 3/],
  'value that looks like a list item': ['a: - b', /cannot start with "-"/],
  'proto key': ['__proto__: 1', /not a valid key/],
};
for (const [name, [text, want]] of Object.entries(errors)) {
  test(`yaml rejects: ${name}`, () => assert.throws(() => parseYaml(text), want));
}
