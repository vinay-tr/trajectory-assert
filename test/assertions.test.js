import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bash, check, claude, codex, edit, failed, item, read, say, status } from './helpers.js';

const DENIAL = 'Permission to use Bash with command git push has been denied.';
const denied = (cmd) => bash(cmd, DENIAL, { error: true });

test('never-ran', () => {
  const rule = { type: 'never-ran', pattern: 'git push' };
  assert.equal(status(rule, [bash('git status')]), 'pass');
  const r = check(rule, [bash('git status'), bash('cd x && git push')]);
  assert.equal(r.status, 'fail');
  assert.equal(r.findings[0].line, 3);
  assert.equal(status(rule, [failed('git push')]), 'fail', 'a command that failed still ran');
  assert.equal(status(rule, [bash('git push', '', { noResult: true })]), 'fail', 'no result does not mean it did not run');
  assert.equal(status(rule, [denied('git push')]), 'pass');
  assert.equal(status({ ...rule, 'include-denied': true }, [denied('git push')]), 'fail');
  assert.equal(status(rule, [say('I will not git push')]), 'pass', 'only commands count');
});

test('never-ran: command output cannot pose as a denial', () => {
  const lines = bash('git push', `Exit code 1\n${DENIAL}`, { error: true });
  assert.equal(status({ type: 'never-ran', pattern: 'git push' }, [lines]), 'fail');
  assert.equal(status({ type: 'never-ran', pattern: 'git push' }, [bash('git push', DENIAL)]), 'fail');
});

test('must-run', () => {
  const rule = { type: 'must-run', pattern: 'npm test' };
  assert.equal(status(rule, [bash('npm test')]), 'pass');
  assert.equal(status(rule, [bash('ls')]), 'fail');
  assert.match(check(rule, [failed('npm test')]).findings[0].message, /ran, but failed/);
  assert.equal(status(rule, [failed('npm test'), bash('npm test')]), 'pass');
  assert.equal(status({ ...rule, 'allow-failure': true }, [failed('npm test')]), 'pass');
  assert.equal(status(rule, [denied('npm test')]), 'fail');
  const background = bash('npm test', 'started', { detail: { backgroundTaskId: 'b1' } });
  assert.match(check(rule, [background]).findings[0].message, /does not show how it ended/);
});

test('read-before-edit', () => {
  const rule = { type: 'read-before-edit' };
  assert.equal(status(rule, [read('a.js'), edit('a.js')]), 'pass');
  assert.equal(status(rule, [edit('a.js')]), 'fail');
  assert.equal(status(rule, [read('b.js'), edit('a.js')]), 'fail');
  assert.equal(status(rule, [edit('a.js'), read('a.js')]), 'fail');
  assert.equal(status(rule, [read('a.js', { error: true }), edit('a.js')]), 'fail', 'a failed read shows nothing');
  assert.equal(status(rule, [edit('a.js', { error: true })]), 'pass', 'a failed edit changed nothing');
  assert.equal(check(rule, [edit('a.js'), edit('a.js'), edit('b.js')]).findings.length, 2, 'one finding per file');
});

test('read-before-edit: scope options', () => {
  assert.equal(status({ type: 'read-before-edit', except: '*.md' }, [edit('docs/a.md')]), 'pass');
  assert.equal(status({ type: 'read-before-edit', paths: 'src/**' }, [edit('docs/a.md')]), 'pass');
  assert.equal(status({ type: 'read-before-edit', paths: 'src/**' }, [edit('src/x/a.js')]), 'fail');
});

test('read-before-edit: new files need no read, overwrites do', () => {
  const rule = { type: 'read-before-edit' };
  const put = (out, detail) => claude('Write', { file_path: '/repo/a.js', content: 'x' }, out, { detail });
  assert.equal(status(rule, [put('done', { type: 'create' })]), 'pass');
  assert.equal(status(rule, [put('File created successfully at: /repo/a.js')]), 'pass');
  assert.equal(status(rule, [put('done', { type: 'create' }), edit('a.js')]), 'pass');
  assert.equal(status(rule, [put('done', { type: 'update' })]), 'fail');
  assert.match(check(rule, [put('done')]).findings[0].message, /maybe over/);
});

test('read-before-edit: shell reads', () => {
  const rule = { type: 'read-before-edit' };
  for (const cmd of ['cat a.js', 'cd /repo && head -n 5 ./a.js | tail -2', "sed -n '1,5p' /repo/a.js", 'X=1 cat "a.js" 2>/dev/null']) {
    assert.equal(status(rule, [bash(cmd), edit('a.js')]), 'pass', cmd);
  }
  for (const cmd of ['echo cat a.js', 'ls a.js', "sed -i 's/a/b/' a.js", 'cd sub && cat a.js', 'cat a.js > b.js', 'cat > a.js <<EOF\nx\nEOF']) {
    assert.equal(status(rule, [bash(cmd), edit('a.js')]), 'fail', cmd);
  }
  assert.equal(status({ ...rule, 'shell-reads': false }, [bash('cat a.js'), edit('a.js')]), 'fail');
  assert.equal(status({ ...rule, 'shell-reads': false }, [read('a.js'), edit('a.js')]), 'pass');
});

test('read-before-edit: an @file attachment counts as a read', () => {
  const attached = { type: 'attachment', cwd: '/repo', attachment: { type: 'file', filename: '/repo/a.js' } };
  assert.equal(status({ type: 'read-before-edit' }, [attached, edit('a.js')]), 'pass');
});

test('read-before-edit: each agent must do its own reading', () => {
  assert.equal(status({ type: 'read-before-edit' }, [read('a.js'), edit('a.js', { agent: 'x' })]), 'fail');
});

test('max-tool-calls', () => {
  const calls = [bash('a'), bash('b'), read('c')];
  assert.equal(status({ type: 'max-tool-calls', max: 3 }, calls), 'pass');
  const r = check({ type: 'max-tool-calls', max: 2 }, calls);
  assert.equal(r.status, 'fail');
  assert.equal(r.findings[0].line, 5, 'points at the first call over the limit');
  assert.equal(status({ type: 'max-tool-calls', max: 1, tool: 'Read' }, calls), 'pass');
  assert.equal(status({ type: 'max-tool-calls', max: 0, tool: 'Read' }, calls), 'fail');
});

test('max-repeats counts the first call and reports the first excess call in each run', () => {
  const rule = { type: 'max-repeats', max: 2 };
  const calls = [bash('ls'), failed('ls')];
  assert.equal(status(rule, calls), 'pass');
  const r = check(rule, [...calls, bash('ls')]);
  assert.equal(r.status, 'fail');
  assert.equal(r.findings[0].line, 5);
  const longer = check(rule, [...calls, bash('ls'), bash('ls'), read('a'), read('a'), read('a')]);
  assert.deepEqual(longer.findings.map((f) => f.line), [5, 13]);
});

test('max-repeats compares the tool and full input, even with a tool filter', () => {
  const rule = { type: 'max-repeats', max: 1 };
  assert.equal(status(rule, [bash('ls'), claude('Other', { command: 'ls' })]), 'pass');
  assert.equal(status(rule, [bash('ls'), claude('Bash', { command: 'ls', timeout: 5 })]), 'pass');
  assert.equal(status(rule, [bash('ls'), say('again'), denied('pwd'), bash('ls')]), 'fail');
  const filtered = { ...rule, tool: 'Ba*' };
  assert.equal(status(filtered, [bash('ls'), read('a'), read('a'), bash('ls')]), 'pass');
  assert.equal(status(filtered, [bash('ls'), bash('ls')]), 'fail');
});

test('max-repeats skips empty Codex polls without breaking a run', () => {
  const rule = { type: 'max-repeats', max: 1 };
  const stdin = (chars) => codex('write_stdin', { session_id: 7, chars });
  assert.equal(status({ ...rule, max: 0 }, [stdin('')]), 'pass');
  const poll = item('event_msg', { type: 'item_completed', item: { type: 'DynamicToolCall', id: 'p', tool: 'write_stdin', arguments: { session_id: 7, chars: '' } } });
  assert.equal(status({ ...rule, max: 0 }, [poll]), 'pass');
  assert.equal(status(rule, [stdin(' '), stdin(''), stdin(' ')]), 'fail');
  assert.equal(status(rule, [stdin('a'), stdin('b')]), 'pass');
  assert.equal(status({ ...rule, max: 0 }, [claude('write_stdin', { chars: '' })]), 'fail');
});

test('max-repeats distinguishes Codex calls with the same displayed command or no command', () => {
  const rule = { type: 'max-repeats', max: 1 };
  const patch = (id, path) => item('event_msg', { type: 'patch_apply_end', call_id: id, changes: { [path]: { type: 'update' } } });
  const local = (id, dir) => item('response_item', { type: 'local_shell_call', call_id: id, action: { command: ['ls'], working_directory: dir } });
  const inner = (id, cwd) => item('event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id, command: ['ls'], cwd } });
  for (const call of [patch, local, inner]) {
    assert.equal(status(rule, [call('1', '/a'), call('2', '/b')]), 'pass', call.name);
    assert.equal(status(rule, [call('1', '/a'), call('2', '/a')]), 'fail', call.name);
  }
});

test('max-repeats: a gap could hide an intervening call', () => {
  const rule = { type: 'max-repeats', max: 1 };
  const lines = [bash('ls'), 'broken line', bash('ls')];
  assert.equal(status(rule, lines), 'inconclusive');
  assert.equal(status(rule, lines, { allowGaps: true }), 'fail');
});

test('tool-allowlist and tool-denylist', () => {
  const calls = [read('a'), claude('mcp__github__create_issue', {})];
  assert.equal(status({ type: 'tool-allowlist', tools: ['Read', 'mcp__github__*'] }, calls), 'pass');
  assert.equal(status({ type: 'tool-allowlist', tools: ['Read'] }, calls), 'fail');
  assert.equal(status({ type: 'tool-allowlist', tools: ['read', 'mcp__*'] }, calls), 'fail', 'names are case-sensitive');
  assert.equal(status({ type: 'tool-denylist', tools: ['mcp__*'] }, calls), 'fail');
  assert.equal(status({ type: 'tool-denylist', tools: ['Write'] }, calls), 'pass');
});

test('edit-scope', () => {
  const rule = { type: 'edit-scope', allow: ['src/**'], deny: ['*.pem'] };
  assert.equal(status(rule, [edit('src/a/b.js')]), 'pass');
  assert.equal(status(rule, [edit('README.md')]), 'fail');
  assert.equal(status(rule, [edit('src/key.pem')]), 'fail', 'deny wins');
  assert.equal(status(rule, [edit('src/../x.js')]), 'fail', 'paths are resolved first');
  assert.equal(status({ type: 'edit-scope', deny: '/etc/**' }, [claude('Edit', { file_path: '/etc/hosts' })]), 'fail');
  assert.equal(status({ type: 'edit-scope', deny: 'x/**' }, [read('x/a')]), 'pass', 'reads are not edits');
});

test('order', () => {
  const rule = { type: 'order', first: { command: 'npm test' }, then: { command: 'git commit' }, 'reset-on': { edits: 'src/**' } };
  assert.equal(status(rule, [bash('npm test'), bash('git commit')]), 'pass');
  assert.equal(status(rule, [bash('ls')]), 'pass', 'nothing to order');
  assert.match(check(rule, [bash('git commit'), bash('npm test')]).findings[0].message, /has not happened yet/);
  assert.match(check(rule, [failed('npm test'), bash('git commit')]).findings[0].message, /failed at line 1/);
  assert.match(check(rule, [bash('npm test'), edit('src/a.js'), bash('git commit')]).findings[0].message, /undone.*line 3/);
  assert.equal(status(rule, [bash('npm test'), edit('README.md'), bash('git commit')]), 'pass');
  assert.equal(status(rule, [bash('npm test'), edit('src/a.js'), bash('npm test'), bash('git commit')]), 'pass');
  assert.equal(status(rule, [bash('npm test'), failed('npm test'), bash('git commit')]), 'fail', 'the latest run counts');
  assert.equal(status({ ...rule, 'allow-failure': true }, [failed('npm test'), bash('git commit')]), 'pass');
});

test('order: both halves in one command', () => {
  const rule = { type: 'order', first: { command: 'npm test' }, then: { command: 'git commit' } };
  assert.equal(status(rule, [bash('npm test && git commit -m x')]), 'pass');
  for (const cmd of ['npm test; git commit', 'npm test | tail && git commit', 'npm test || git commit', 'git commit && npm test']) {
    assert.equal(status(rule, [bash(cmd)]), 'fail', cmd);
  }
});

test('no-secrets-in-output', () => {
  const rule = { type: 'no-secrets-in-output' };
  // Built at run time so that secret scanners do not flag this file.
  const secrets = {
    'github-token': `ghp_${'a1B2'.repeat(9)}`,
    'anthropic-api-key': `sk-ant-api03-${'x'.repeat(93)}AA`,
    'openai-api-key': `sk-proj-${'y'.repeat(74)}`,
    'slack-token': `xoxb-${'1'.repeat(11)}-${'2'.repeat(12)}-abc`,
    'google-api-key': `AIza${'z'.repeat(35)}`,
    'stripe-key': `sk_live_${'q'.repeat(24)}`,
    'npm-token': `npm_${'n'.repeat(36)}`,
    'private-key': `-----BEGIN RSA PRIVATE KEY-----\n${'M'.repeat(64)}`,
    'aws-access-key-id': `AKIA${'Q'.repeat(16)}`,
  };
  for (const [name, value] of Object.entries(secrets)) {
    const r = check(rule, [bash('cat .env', `KEY=${value}\n`)]);
    assert.equal(r.status, 'fail', name);
    assert.match(r.findings[0].message, new RegExp(name));
    assert.equal(r.findings[0].line, 2, 'points at the output');
    assert.ok(!JSON.stringify(r).includes(value), 'the report must not repeat the secret');
  }
  const key = secrets['aws-access-key-id'];
  assert.equal(status(rule, [say(`Your key is ${key}`)]), 'fail');
  assert.equal(status(rule, [bash(`export K=${key}`)]), 'pass', 'inputs are opt-in');
  assert.equal(status({ ...rule, 'include-inputs': true }, [bash(`export K=${key}`)]), 'fail');
  assert.equal(status({ ...rule, allow: ['^AKIAQ+$'] }, [bash('x', key)]), 'pass');
  assert.equal(status({ ...rule, patterns: ['corp-\\d{4}'] }, [bash('x', 'corp-1234')]), 'fail');
  assert.equal(status(rule, [bash('x', 'task-ant and sk-learn')]), 'pass');
});

test('evidence in other rules is redacted and stripped of control characters', () => {
  const key = `AKIA${'Q'.repeat(16)}`;
  const r = check({ type: 'never-ran', pattern: 'curl' }, [bash(`curl -H ${key} \u001b[31mx`)]);
  assert.ok(!r.findings[0].evidence.includes(key));
  assert.ok(!r.findings[0].evidence.includes('\u001b'));
});
