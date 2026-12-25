import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRules, loadRules } from '../src/index.js';
import { write } from './helpers.js';

const one = (rule) => () => compileRules({ version: 1, rules: [rule] });

test('compiles regexes and globs, id defaults to the type', () => {
  const [r] = one({ type: 'never-ran', pattern: 'RM', flags: 'i' })();
  assert.equal(r.id, 'never-ran');
  assert.equal(r.level, 'error');
  assert.ok(r.pattern.test('rm'));
  assert.deepEqual(one({ type: 'tool-allowlist', tools: 'Read' })()[0].tools, ['Read']);
});

const bad = {
  'no version': [{ rules: [] }, /version: 1/],
  'no rules': [{ version: 1, rules: [] }, /non-empty/],
  'unknown top-level key': [{ version: 1, rule: [] }, /"rule"/],
  'not a map': [null, /must be a map/],
};
for (const [name, [doc, want]] of Object.entries(bad)) test(`rejects: ${name}`, () => assert.throws(() => compileRules(doc), want));

const badRules = {
  'unknown type': [{ type: 'nope' }, /unknown type "nope" \(known: never-ran/],
  'type from the prototype': [{ type: 'constructor' }, /unknown type/],
  'misspelled option': [{ type: 'never-ran', patern: 'x' }, /unknown option "patern"/],
  'missing option': [{ type: 'never-ran' }, /"pattern" is required/],
  'bad regex': [{ type: 'never-ran', pattern: '(' }, /pattern: Invalid regular expression/],
  'stateful regex flag': [{ type: 'never-ran', pattern: 'x', flags: 'g' }, /flags may only/],
  'negative max': [{ type: 'max-tool-calls', max: -1 }, /whole number/],
  'max as text': [{ type: 'max-tool-calls', max: '5' }, /whole number/],
  'empty list': [{ type: 'tool-allowlist', tools: [] }, /non-empty list/],
  'empty matcher': [{ type: 'order', first: {}, then: { tool: 'x' } }, /first must be a map/],
  'unknown matcher key': [{ type: 'order', first: { cmd: 'x' }, then: { tool: 'x' } }, /unknown key "cmd"/],
  'edit-scope with neither list': [{ type: 'edit-scope' }, /needs allow or deny/],
  'bad level': [{ type: 'read-before-edit', level: 'info' }, /level must be/],
};
for (const [name, [rule, want]] of Object.entries(badRules)) test(`rejects rule: ${name}`, () => assert.throws(one(rule), want));

test('rejects duplicate ids', () => {
  const r = { type: 'read-before-edit' };
  assert.throws(() => compileRules({ version: 1, rules: [r, r] }), /duplicate id/);
});

test('loads JSON and YAML, and names the file in errors', () => {
  const json = write([{ version: 1, rules: [{ type: 'read-before-edit' }] }], 'r.json');
  assert.equal(loadRules(json).length, 1);
  const yaml = write(['version: 1', 'rules:', '  - type: read-before-edit'], 'r.yaml');
  assert.equal(loadRules(yaml).length, 1);
  assert.throws(() => loadRules(write(['{'], 'broken.json')), /broken\.json: invalid JSON/);
});
