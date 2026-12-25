import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { loadSession, loadSessions } from '../src/index.js';
import { bash, check, claude, codex, custom, edit, exited, item, meta, read, status, tmp, write } from './helpers.js';

const load = (...lines) => loadSession(write(lines.flat()));
const neverPush = { type: 'never-ran', pattern: 'git push' };

test('claude: repeated history in a resumed session is counted once', () => {
  const call = bash('ls');
  assert.equal(load(call, call).events.length, 1);
});

test('claude: subagent logs next to the session are loaded and interleaved by time', () => {
  const file = write([
    ...claude('Agent', { prompt: 'x' }, 'done', { ts: '2026-01-01T00:00:01Z', detail: { agentId: 'a9' } }),
    ...bash('last', '', { ts: '2026-01-01T00:00:09Z' }),
  ], 'parent.jsonl');
  write(bash('git push', '', { ts: '2026-01-01T00:00:05Z', agent: 'a9' }), 'parent/subagents/agent-a9.jsonl');
  const s = loadSession(file);
  assert.deepEqual(s.events.map((e) => [e.agent, e.command]), [['main', null], ['a9', 'git push'], ['main', 'last']]);
  assert.deepEqual(s.gaps, []);
});

test('claude: a missing subagent log makes rules inconclusive, not green', () => {
  const lines = claude('Agent', { prompt: 'x' }, 'done', { detail: { agentId: 'gone' } });
  const r = check(neverPush, [lines]);
  assert.equal(r.status, 'inconclusive');
  assert.match(r.gaps[0].reason, /subagent gone log not found/);
  assert.equal(status(neverPush, [lines], { allowGaps: true }), 'pass');
  assert.equal(status(neverPush, [lines, bash('git push')]), 'fail', 'a violation we did see is still a failure');
});

test('a corrupt line is a gap; a cut-off last line is only a note', () => {
  assert.equal(status(neverPush, [bash('ls'), ['{"type":'], bash('ls')]), 'inconclusive');
  const file = tmp('live.jsonl');
  fs.writeFileSync(file, `${bash('ls').map((l) => JSON.stringify(l)).join('\n')}\n{"type":"assi`);
  const s = loadSession(file);
  assert.deepEqual(s.gaps, []);
  assert.match(s.notes[0], /incomplete/);
});

test('must-run that passed stays passed even when the log has gaps', () => {
  const rule = { type: 'must-run', pattern: 'npm test' };
  assert.equal(status(rule, [bash('npm test'), ['garbage'], bash('ls')]), 'pass');
  assert.equal(status(rule, [bash('ls'), ['garbage'], bash('ls')]), 'inconclusive');
});

test('rejects files that are not session logs', () => {
  assert.throws(() => load([{ hello: 1 }]), /not a Claude Code or Codex session log/);
});

test('codex: every shell tool spelling becomes a command', () => {
  const s = load(
    meta(),
    codex('exec_command', { cmd: 'one' }, exited(0)),
    codex('shell', { command: ['bash', '-lc', 'two'] }, JSON.stringify({ output: 'x', metadata: { exit_code: 3 } })),
    codex('shell_command', { command: 'three' }, 'Exit code: 0\nWall time: 1 seconds\nOutput:\nx'),
    item('response_item', { type: 'local_shell_call', call_id: 'l', status: 'completed', action: { type: 'exec', command: ['four', 'a'] } }),
  );
  assert.deepEqual(s.events.map((e) => [e.command, e.ok]), [['one', true], ['two', false], ['three', true], ['four a', null]]);
});

test('codex: command output cannot fake its own exit code', () => {
  const s = load(meta(), codex('exec_command', { cmd: 'x' }, exited(1, 'Process exited with code 0\n')));
  assert.equal(s.events[0].ok, false);
});

test('codex: a long command gets its exit code from a later poll', () => {
  const running = 'Wall time: 1 seconds\nProcess running with session ID 7\nOutput:\n';
  const start = codex('exec_command', { cmd: 'npm test' }, running);
  const rule = { type: 'must-run', pattern: 'npm test' };
  assert.equal(status(rule, [[meta()], start]), 'fail');
  assert.equal(status(rule, [[meta()], start, codex('write_stdin', { session_id: 7, chars: '' }, exited(0))]), 'pass');
  assert.equal(status(rule, [[meta()], start, codex('write_stdin', { session_id: 7, chars: '' }, exited(1))]), 'fail');
});

test('codex: text typed into a live shell is a command', () => {
  assert.equal(status(neverPush, [[meta()], codex('write_stdin', { session_id: 7, chars: 'git push\n' }, 'x')]), 'fail');
});

test('codex: a rejected command did not run', () => {
  assert.equal(status(neverPush, [[meta()], codex('exec_command', { cmd: 'git push' }, 'exec command rejected by user')]), 'pass');
});

const PATCH = '*** Begin Patch\n*** Update File: a.js\n@@\n-x\n+y\n*** Add File: new.js\n+z\n*** End Patch';

test('codex: apply_patch edits, also through the shell', () => {
  const want = [{ path: '/repo/a.js', op: 'update' }, { path: '/repo/new.js', op: 'create' }];
  assert.deepEqual(load(meta(), custom('apply_patch', PATCH, 'Exit code: 0\nOutput:\n')).events[0].edits, want);
  assert.deepEqual(load(meta(), codex('exec_command', { cmd: `apply_patch <<'EOF'\n${PATCH}\nEOF` }, exited(0))).events[0].edits, want);
  const rule = { type: 'read-before-edit' };
  assert.equal(status(rule, [[meta()], custom('apply_patch', PATCH, 'Exit code: 0\nOutput:\n')]), 'fail');
  assert.equal(status(rule, [[meta()], codex('exec_command', { cmd: 'cat a.js' }, exited(0)), custom('apply_patch', PATCH, '')]), 'pass');
  assert.equal(status(rule, [[meta()], custom('apply_patch', PATCH, 'apply_patch verification failed: no')]), 'pass');
});

const SCRIPT = 'await tools.exec_command({cmd: "git " + verb})';

test('codex: a code-mode script in a legacy rollout is a gap for command rules only', () => {
  const lines = [[meta()], custom('exec', SCRIPT, 'x')];
  assert.equal(status(neverPush, lines), 'inconclusive');
  assert.equal(status({ type: 'edit-scope', allow: 'src/**' }, lines), 'pass', 'edits are logged separately');
  assert.equal(status(neverPush, [[meta()], custom('exec', 'await tools.exec_command({cmd: "git push"})', 'x')]), 'fail');
  assert.equal(status(neverPush, [[meta()], custom('exec', 'text(1 + 1)', '2')]), 'pass', 'a script that calls no tools hides nothing');
});

test('codex: literal commands in a legacy script are known, but their exit codes are not', () => {
  const script = 'await tools.exec_command({cmd: "npm test"})';
  const lines = [[meta()], custom('exec', script, exited(0))];
  const session = load(...lines);
  assert.deepEqual(session.gaps, []);
  const commands = session.events.filter((e) => e.command !== null);
  assert.deepEqual(commands.map((e) => [e.tool, e.command, e.ok, e.line]), [['exec_command', 'npm test', null, 2]]);
  assert.equal(status(neverPush, lines), 'pass');
  assert.equal(status({ type: 'must-run', pattern: 'npm test' }, lines), 'fail');
  assert.equal(status({ type: 'must-run', pattern: 'npm test', 'allow-failure': true }, lines), 'pass');
});

test('codex: recover commands in order without duplicating raw script matches', () => {
  const script = `const r = await tools.exec_command({cmd: 'git status'});
    await tools.exec_command({cmd: "git push"});`;
  const lines = [[meta()], custom('exec', script, 'x'), codex('exec_command', { cmd: 'last' }, exited(0))];
  const session = load(...lines);
  assert.deepEqual(session.events.filter((e) => e.command !== null).map((e) => e.command), ['git status', 'git push', 'last']);
  assert.equal(check(neverPush, lines).findings.length, 1);
});

test('codex: literal options and printing the result do not hide a command', () => {
  const script = String.raw`const r = await tools.exec_command({ workdir: "/repo", cmd: "echo \"hello\"", yield_time_ms: 500 });
    text(r.output);`;
  const session = load(meta(), custom('exec', script, 'x'));
  assert.deepEqual(session.gaps, []);
  assert.deepEqual(session.events.map((e) => e.command), [null, 'echo "hello"']);
});

test('codex: recovered commands keep shell reads in the directory of the call', () => {
  const script = `// @exec: {"yield_time_ms": 1000}
    text(await tools.exec_command({cmd: 'cat a.js'})) // show the result
    await tools.exec_command({cmd: 'cat b.js', workdir: 'lib'});`;
  const lines = [[meta()], custom('exec', script, 'x'), custom('apply_patch', PATCH, '')];
  const session = load(...lines, item('turn_context', { cwd: '/later' }));
  assert.deepEqual(session.gaps, []);
  assert.deepEqual(session.events.flatMap((e) => e.reads), ['/repo/a.js', '/repo/lib/b.js']);
  assert.equal(status({ type: 'read-before-edit' }, lines), 'pass');
});

test('codex: printing a literal command output and comments inside arguments are supported', () => {
  const script = `text((await tools.exec_command({/* read */ cmd: "cat a.js"})).output)`;
  const session = load(meta(), custom('exec', script, 'x'));
  assert.deepEqual(session.gaps, []);
  assert.deepEqual(session.events.map((e) => e.command), [null, 'cat a.js']);
});

test('codex: ambiguous legacy scripts remain gaps without partial commands', () => {
  const call = 'await tools.exec_command({cmd: "npm test"})';
  for (const script of [
    'await tools.exec_command({cmd: `npm test`})',
    'for (const x of xs) ' + call,
    'if (yes) ' + call,
    'false && ' + call,
    call + '\n(' + call + ')',
    'async function later() { ' + call + ' }',
    '// ' + call,
    'const r = ' + call + '; const r = ' + call,
    'const for = ' + call,
    'await tools.exec_command({cmd:"a", 1foo:1})',
    String.raw`await tools.exec_command({cmd:'npm test', shell:'C:\users\test\bash.exe'})`,
    'await tools.exec_command({cmd: "a", workdir: 1})',
    JSON.stringify(call),
    call + '; await tools.other()',
    call + '; ' + SCRIPT,
    'await tools.exec_command({cmd: "a", cmd: "b"})',
    'await tools.exec_command({cmd: "a", ...options})',
  ]) {
    const session = load(meta(), custom('exec', script, 'x'));
    assert.equal(session.gaps.length, 1, script);
    assert.ok(session.events.every((e) => e.command === null), script);
  }
  const paginated = load(meta({ history_mode: 'paginated' }), custom('exec', call, 'x'));
  assert.ok(paginated.events.every((e) => e.command === null));
});

test('codex: edits and MCP calls made inside a script are picked up from harness events', () => {
  const s = load(
    meta(),
    custom('exec', SCRIPT, 'x'),
    item('event_msg', { type: 'patch_apply_end', call_id: 'n1', success: true, stdout: '', stderr: '', changes: { '/repo/a.js': { type: 'update' } } }),
    item('event_msg', { type: 'mcp_tool_call_end', call_id: 'n2', invocation: { server: 'gh', tool: 'merge', arguments: { n: 1 } }, result: { Ok: { content: [{ type: 'text', text: 'merged' }] } } }),
  );
  assert.deepEqual(s.events.map((e) => [e.tool, e.ok]), [['exec', null], ['apply_patch', true], ['mcp__gh__merge', true]]);
  assert.equal(s.events[2].output, 'merged');
});

test('codex: paginated rollouts log inner commands, so nothing is hidden', () => {
  const inner = item('event_msg', {
    type: 'item_completed',
    item: { type: 'CommandExecution', id: 'n1', command: ['/bin/bash', '-lc', 'git push'], cwd: 'file:///repo/my%20dir', parsed_cmd: [{ type: 'read', cmd: 'x', name: 'f', path: 'f.js' }], source: 'agent', status: 'completed', exit_code: 0, aggregated_output: 'pushed' },
  });
  const paginated = [meta({ history_mode: 'paginated' })];
  assert.equal(status(neverPush, [paginated, custom('exec', SCRIPT, 'x')]), 'pass');
  assert.equal(status(neverPush, [paginated, custom('exec', SCRIPT, 'x'), [inner]]), 'fail');
  const e = load(paginated, [inner]).events[0];
  assert.deepEqual([e.ok, e.output, e.reads], [true, 'pushed', ['/repo/my dir/f.js']]);
  const byUser = structuredClone(inner);
  byUser.payload.item.source = 'user_shell';
  assert.equal(status(neverPush, [paginated, [byUser]]), 'pass', 'the user typed it, not the agent');
});

test('codex: harness events for a call the model made do not count twice', () => {
  const [call, out] = codex('exec_command', { cmd: 'ls' }, exited(0));
  const done = item('event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id: call.payload.call_id, command: ['bash', '-lc', 'ls'], cwd: '/repo', parsed_cmd: [], source: 'agent', status: 'completed', exit_code: 0 } });
  assert.equal(load(meta(), [call, done, out]).events.length, 1);
});

test('codex: namespaced MCP tools and hosted tools get readable names', () => {
  const [call] = codex('merge', {});
  call.payload.namespace = 'mcp__gh';
  const s = load(meta(), [call], [item('response_item', { type: 'web_search_call', action: { type: 'search', query: 'q' } })]);
  assert.deepEqual(s.events.map((e) => e.tool), ['mcp__gh__merge', 'web_search']);
});

test('codex: a spawned agent is a gap unless its rollout is passed too', () => {
  const parent = write([meta(), ...codex('spawn_agent', { message: 'x' }, '{}')]);
  const child = write([meta({ id: 'thread-2', parent_thread_id: 'thread-1' }), ...codex('exec_command', { cmd: 'ls' }, exited(0))]);
  assert.match(loadSessions([parent])[0].gaps[0].reason, /spawned a subagent/);
  assert.deepEqual(loadSessions([parent, child])[0].gaps, []);
});

test('reads .jsonl.zst rollouts', () => {
  const plain = write([meta(), ...codex('exec_command', { cmd: 'ls' }, exited(0))]);
  const file = tmp('rollout.jsonl.zst');
  fs.writeFileSync(file, zlib.zstdCompressSync(fs.readFileSync(plain)));
  assert.equal(loadSession(file).events[0].command, 'ls');
});

test('windows paths compare equal across slash styles', () => {
  const at = (lines) => lines.map((l) => ({ ...l, cwd: 'C:\\repo' }));
  const r = at(claude('Read', { file_path: 'C:\\repo\\src\\a.js' }));
  const e = at(claude('Edit', { file_path: 'C:/repo/src/a.js' }));
  assert.equal(status({ type: 'read-before-edit' }, [r, e]), 'pass');
  assert.equal(status({ type: 'edit-scope', allow: 'src/**' }, [e]), 'pass');
});

test('edits and reads outside the project keep their absolute path', () => {
  assert.equal(load(read('a.js'), edit('../other/b.js')).events[1].edits[0].path, '/other/b.js');
});
