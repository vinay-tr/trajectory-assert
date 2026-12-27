import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ASSERTIONS } from '../src/assertions.js';
import { bash, codex, custom, meta, tmp, write } from './helpers.js';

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

test('--events --json exports Claude tool calls and redacts their arguments and results', () => {
  const token = 'npm_' + 'a'.repeat(36);
  const file = write(bash(`echo\n${token}`, token));
  const r = run(['--events', '--json', file]);
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes(token));
  const report = JSON.parse(r.stdout);
  assert.equal(report.version, 1);
  const [{ events, ...session }] = report.sessions;
  assert.deepEqual(session, { file, format: 'claude', id: 's', gaps: [] });
  assert.equal(events[0].tool, 'Bash');
  assert.equal(events[0].command, 'echo\n[npm-token]');
  assert.equal(events[0].input, JSON.stringify({ command: 'echo\n[npm-token]' }));
  assert.equal(events[0].output, '[npm-token]');
  assert.equal(events[0].script, null);
});

test('--events --json preserves Codex gaps and redacts code-mode scripts', () => {
  const token = 'npm_' + 'b'.repeat(36);
  const file = write([
    meta(),
    ...custom('exec', `await tools.example("${token}")`, 'ok'),
    ...codex('write_stdin', { session_id: 7, chars: 'ls' }, 'ok'),
  ]);
  const r = run(['--json', '--events', file]);
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes(token));
  const [session] = JSON.parse(r.stdout).sessions;
  assert.equal(session.format, 'codex');
  assert.equal(session.id, 'thread-1');
  assert.equal(session.gaps[0].hides, 'commands');
  assert.equal(session.events[0].script, 'await tools.example("[npm-token]")');
  assert.equal(session.events[0].command, null);
  assert.equal(session.events[1].command, 'ls');
  assert.ok(!('terminal' in session.events[1]));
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
