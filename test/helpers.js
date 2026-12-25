import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { compileRules, evaluate, loadSession } from '../src/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trajectory-assert-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
/** Write a temp file and return its path. `lines` may hold objects or raw strings. */
export function write(lines, name = `log-${++n}.jsonl`) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''));
  return file;
}
export const tmp = (name) => path.join(dir, name);

const CWD = '/repo';
let id = 0;

/** One Claude Code tool call and its result. `extra`: { error, detail, agent, ts, noResult }. */
export function claude(name, input, output = 'ok', extra = {}) {
  const callId = `toolu_${++id}`;
  const base = {
    cwd: CWD, sessionId: 's', timestamp: extra.ts ?? '2026-01-01T00:00:00.000Z',
    ...(extra.agent ? { agentId: extra.agent, isSidechain: true } : {}),
  };
  const call = { ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input }] } };
  if (extra.noResult) return [call];
  const result = { type: 'tool_result', tool_use_id: callId, content: output, ...(extra.error ? { is_error: true } : {}) };
  return [call, { ...base, type: 'user', message: { role: 'user', content: [result] }, ...(extra.detail ? { toolUseResult: extra.detail } : {}) }];
}
export const bash = (command, output, extra) => claude('Bash', { command }, output, extra);
export const failed = (command) => bash(command, 'Exit code 1\nboom', { error: true });
export const read = (p, extra) => claude('Read', { file_path: `${CWD}/${p}` }, 'text', extra);
export const edit = (p, extra) => claude('Edit', { file_path: `${CWD}/${p}`, old_string: 'a', new_string: 'b' }, 'updated', extra);
export const say = (text) => [{ type: 'assistant', cwd: CWD, message: { role: 'assistant', content: [{ type: 'text', text }] } }];

export const item = (type, payload) => ({ timestamp: '2026-01-01T00:00:00.000Z', type, payload });
export const meta = (extra = {}) => item('session_meta', { id: 'thread-1', cwd: CWD, ...extra });
/** One Codex function call and its output. */
export function codex(name, args, output) {
  const call_id = `call_${++id}`;
  return [
    item('response_item', { type: 'function_call', name, call_id, arguments: JSON.stringify(args) }),
    ...(output === undefined ? [] : [item('response_item', { type: 'function_call_output', call_id, output })]),
  ];
}
export const custom = (name, input, output, call_id = `call_${++id}`) => [
  item('response_item', { type: 'custom_tool_call', name, call_id, input }),
  item('response_item', { type: 'custom_tool_call_output', call_id, output }),
];
export const exited = (code, out = '') => `Wall time: 0.1 seconds\nProcess exited with code ${code}\nOutput:\n${out}`;

/** Run one rule over log lines and return its result. */
export function check(rule, lines, options) {
  const [result] = evaluate(loadSession(write(lines.flat())), compileRules({ version: 1, rules: [rule] }), options);
  return result;
}
export const status = (...args) => check(...args).status;
