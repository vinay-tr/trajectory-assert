import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ASSERTIONS } from '../src/assertions.js';
import { githubReport } from '../src/report.js';
import { bash, tmp, write } from './helpers.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (args, cwd = root) => spawnSync(process.execPath, [path.join(root, 'bin/trajectory-assert.js'), ...args], { cwd, encoding: 'utf8' });
const RULES = ['--rules', 'examples/rules.yaml'];
const log = (name) => `examples/logs/${name}.jsonl`;

test('exit 0 when every rule holds, for both formats', () => {
  const r = run([log('claude-good'), log('codex-good'), ...RULES]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /14 passed, 0 failed in 2 sessions/);
});

test('exit 1 and file:line when a rule fails', () => {
  const r = run([log('claude-bad'), ...RULES]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /claude-bad\.jsonl:10 {2}ran a forbidden command {2}git push --force origin main/);
  assert.match(r.stdout, /3 passed, 4 failed/);
  assert.ok(!r.stdout.includes('AKIA'));
});

test('--github appends one annotation per finding and preserves the text report and exit code', () => {
  const plain = run([log('claude-bad'), ...RULES]);
  const result = run([log('claude-bad'), ...RULES, '--github']);
  assert.equal(result.status, plain.status);
  assert.ok(result.stdout.startsWith(plain.stdout));
  const annotations = result.stdout.slice(plain.stdout.length).trim().split('\n');
  assert.ok(annotations.includes('::error title=no-force-push::ran a forbidden command'));
  assert.ok(annotations.every((line) => /^::error title=[^,]+::/.test(line)));
  const json = JSON.parse(run([log('claude-bad'), ...RULES, '--json']).stdout);
  assert.equal(annotations.length, json.sessions.flatMap((s) => s.results).flatMap((r) => r.findings).length);
  const good = run([log('claude-good'), ...RULES]);
  const goodGithub = run([log('claude-good'), ...RULES, '--github']);
  assert.equal(goodGithub.status, 0);
  assert.equal(goodGithub.stdout, good.stdout);
});

test('--github uses warning annotations for level: warn and keeps exit zero', () => {
  const rules = write([{ version: 1, rules: [{ id: 'warn-ci', type: 'never-ran', pattern: 'npm', level: 'warn' }] }], 'github-warn.json');
  const result = run([log('claude-good'), '-r', rules, '--github']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /::warning title=warn-ci::ran a forbidden command\n$/);
});

test('githubReport escapes data and properties, omits log filenames and redacts known tokens', () => {
  const token = 'ghp_' + 'a'.repeat(36);
  const result = githubReport([{ results: [{
    level: 'error', id: 'name%,file=unsafe:here\r\n',
    findings: [{ file: 'unsafe.jsonl', message: `line%\r\n::warning::${token}` }],
  }] }]);
  assert.equal(result, '::error title=name%25%2Cfile=unsafe%3Ahere%0D%0A::line%25%0D%0A::warning::[github-token]\n');
});

test('--github is not combined with JSON or events output', () => {
  for (const option of ['--json', '--events']) {
    const result = run([log('claude-good'), ...RULES, '--github', option]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--github cannot be combined/);
  }
});

test('exit 1 when inconclusive, unless gaps are allowed', () => {
  const rules = write([{ version: 1, rules: [{ type: 'never-ran', pattern: 'git push' }] }], 'push.json');
  assert.equal(run([log('codex-code-mode'), '-r', rules]).status, 1);
  assert.equal(run([log('codex-code-mode'), '-r', rules, '--allow-gaps']).status, 0);
});

test('exit 2 for bad input, with one line on stderr', () => {
  for (const args of [[], ['nope.jsonl', ...RULES], [log('claude-good'), '-r', 'nope.yaml'], [log('claude-good')], ['--bogus'], ['src', ...RULES], ['package.json', ...RULES]]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^trajectory-assert: .+\n$/);
    assert.equal(r.stdout, '');
  }
});

test('level: warn reports but does not fail', () => {
  const rules = write([{ version: 1, rules: [{ type: 'never-ran', pattern: 'npm', level: 'warn' }] }], 'warn.json');
  const r = run([log('claude-good'), '-r', rules]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /WARN .*\n.*npm test/);
});

test('finds the default rules file and walks directories without loading subagents twice', () => {
  write(['version: 1', 'rules:', '  - type: max-tool-calls', '    max: 1'], 'proj/trajectory-assert.yaml');
  write(bash('ls'), 'proj/logs/s.jsonl');
  write(bash('ls', '', { agent: 'a' }), 'proj/logs/s/subagents/agent-a.jsonl');
  const r = run(['logs', '--json'], tmp('proj'));
  const report = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.equal(report.ok, false);
  assert.equal(report.sessions.length, 1);
  assert.equal(report.sessions[0].toolCalls, 2);
  assert.equal(report.sessions[0].results[0].status, 'fail');
});

test('--events, --help and --version', () => {
  assert.match(run(['--events', log('codex-good')]).stdout, /update {2}\/work\/shop\/src\/cart\.js/);
  assert.match(run(['--help']).stdout, /Exit codes/);
  assert.equal(run(['--version']).stdout.trim(), JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version);
});

test('README demo output is what the tool prints, and docs cover every type and option', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.ok(readme.includes(run([log('claude-bad'), ...RULES]).stdout.trim()), 'README demo is out of date');
  const docs = fs.readFileSync(path.join(root, 'docs/rules.md'), 'utf8');
  for (const [type, { options }] of Object.entries(ASSERTIONS)) {
    const section = docs.split(`\n## ${type}\n`)[1]?.split('\n## ')[0];
    assert.ok(section, `docs/rules.md has no section for ${type}`);
    for (const option of Object.keys(options)) assert.ok(section.includes(`\`${option}\``), `${type}: ${option} is not documented`);
  }
});
