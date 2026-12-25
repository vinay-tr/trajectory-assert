// Codex CLI rollouts: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
// Each line is {timestamp, type, payload}. Model-facing calls are `response_item` lines; what the
// harness did with them is in `event_msg` lines. The two are joined on the call id.
import { makeEvent, textOf } from './event.js';
import { resolvePath } from './paths.js';
import { patchEdits, shellReads } from './shell.js';

const ENVELOPES = new Set(['session_meta', 'response_item', 'event_msg', 'turn_context']);
const SHELLS = new Set(['exec_command', 'shell', 'shell_command', 'container.exec']);

export const isCodexRecord = (r) => ENVELOPES.has(r.type) && r.payload !== null && typeof r.payload === 'object';

export function parseCodex(records, file) {
  const events = [];
  const byId = new Map();
  const terminals = new Map(); // unified-exec session id -> the event that started it
  const spawns = [];
  const scriptDirs = new Map();
  let meta = null;
  let cwd = null;

  const add = (e) => {
    events.push(e);
    if (e.id) byId.set(e.id, e);
    return e;
  };

  for (const { line, value: r } of records) {
    if (!isCodexRecord(r)) continue;
    const p = r.payload;
    const at = { file, line, ts: r.timestamp ?? '' };
    if (r.type === 'session_meta') { meta ??= p; cwd ??= p.cwd ?? null; continue; }
    if (r.type === 'turn_context') { cwd = p.cwd ?? cwd; continue; }
    if (r.type === 'event_msg') { harnessEvent(p, at); continue; }

    if (p.type === 'message') {
      const text = p.role === 'assistant' ? textOf(p.content) : '';
      if (text) add(makeEvent({ ...at, kind: 'message', output: text, outputLine: line }));
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      if (byId.has(p.call_id)) continue;
      const e = add(modelCall(p, at));
      if (e.tool === 'spawn_agent' || e.tool.endsWith('__spawn_agent')) spawns.push({ line, agent: null });
    } else if (p.type === 'local_shell_call') {
      if (byId.has(p.call_id)) continue;
      add(shellEvent({ ...at, id: p.call_id, tool: 'local_shell' }, unwrap(p.action?.command), p.action?.working_directory));
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const e = byId.get(p.call_id);
      if (e) modelResult(e, p.output, line);
    } else if (typeof p.type === 'string' && p.type.endsWith('_call')) {
      add(makeEvent({ ...at, id: p.call_id ?? p.id ?? null, tool: p.type.slice(0, -5), input: JSON.stringify(p.action ?? p.arguments ?? {}) }));
    }
  }

  function modelCall(p, at) {
    const tool = p.namespace && p.namespace !== 'functions' ? `${p.namespace.replace(/__$/, '')}__${p.name}` : p.name;
    const base = { ...at, id: p.call_id, tool };
    if (p.type === 'custom_tool_call') {
      const e = makeEvent({ ...base, input: p.input ?? '' });
      if (tool === 'apply_patch') e.edits = patchEdits(e.input, cwd);
      if (tool === 'exec') { e.script = e.input; scriptDirs.set(e, cwd); }
      return e;
    }
    let args = {};
    try { args = JSON.parse(p.arguments || '{}') ?? {}; } catch { /* the model can emit broken JSON; keep the raw text */ }
    if (SHELLS.has(tool)) {
      const e = shellEvent(base, unwrap(args.cmd ?? args.command), args.workdir);
      e.input = p.arguments ?? '';
      return e;
    }
    const e = makeEvent({ ...base, input: p.arguments ?? '' });
    if (tool === 'apply_patch') e.edits = patchEdits(String(args.input ?? args.patch ?? ''), cwd);
    if (tool === 'write_stdin') {
      e.terminal = args.session_id;
      if (args.chars) e.command = String(args.chars); // typed into a live shell
    }
    return e;
  }

  function shellEvent(base, command, workdir, root = cwd) {
    const dir = workdir ? resolvePath(root, workdir) : root;
    return makeEvent({
      ...base,
      command,
      input: command,
      reads: shellReads(command, dir),
      edits: /\bapply_patch\b/.test(command) ? patchEdits(command, dir) : [],
    });
  }

  function modelResult(e, output, line) {
    let text = textOf(output);
    let exit = null;
    if (/^\{"output":/.test(text)) {
      try {
        const old = JSON.parse(text); // older shell tool: {"output": "...", "metadata": {"exit_code": 0}}
        exit = old.metadata?.exit_code ?? null;
        text = String(old.output);
      } catch { /* not that shape */ }
    }
    e.output = text;
    e.outputLine = line;
    // Only trust the header the harness writes, not the command's own output.
    const header = text.split(/^Output:$/m)[0];
    exit ??= /^(?:Process exited with code|Exit code:) (-?\d+)$/m.exec(header)?.[1] ?? null;
    if (/^(exec command |patch )?rejected by (user|configuration)/.test(text)) { e.denied = true; e.ok = false; }
    else if (exit !== null) e.ok = Number(exit) === 0;
    else if (text.startsWith('apply_patch verification failed')) e.ok = false;

    const running = /^Process running with session ID (\d+)$/m.exec(header)?.[1];
    if (running && e.command !== null && e.terminal === undefined) terminals.set(running, e);
    const owner = e.terminal !== undefined && terminals.get(String(e.terminal));
    if (owner && exit !== null) owner.ok = Number(exit) === 0;
  }

  /** What the harness recorded. Fills in the matching call, or adds one made inside a script. */
  function harnessEvent(p, at) {
    const item = p.type === 'item_completed' ? p.item : null;
    if (p.type === 'patch_apply_end') patched(p.call_id, p.changes, p.success, p, at);
    else if (item?.type === 'FileChange') patched(item.id, item.changes, item.status ? item.status === 'completed' : null, item, at);
    else if (p.type === 'mcp_tool_call_end') {
      const failed = p.result?.Err !== undefined || p.result?.Ok?.isError === true;
      called(p.call_id, `mcp__${p.invocation?.server}__${p.invocation?.tool}`, p.invocation?.arguments, p.result?.Err ?? textOf(p.result?.Ok?.content), !failed, at);
    } else if (item?.type === 'McpToolCall') {
      called(item.id, `mcp__${item.server}__${item.tool}`, item.arguments, item.error?.message ?? textOf(item.result?.content), item.status === 'completed', at);
    } else if (item?.type === 'DynamicToolCall') {
      called(item.id, item.namespace ? `${item.namespace}__${item.tool}` : item.tool, item.arguments, '', null, at);
    } else if (item?.type === 'CommandExecution' && item.source !== 'user_shell') {
      let e = byId.get(item.id);
      if (!e) {
        e = add(shellEvent({ ...at, id: item.id, tool: 'exec_command' }, unwrap(item.command), item.cwd));
        e.output = item.aggregated_output ?? '';
        e.outputLine = at.line;
      }
      if (typeof item.exit_code === 'number') e.ok = item.exit_code === 0;
      if (item.status === 'declined') { e.denied = true; e.ok = false; }
      for (const c of item.parsed_cmd ?? []) {
        if (c.type === 'read' && c.path) e.reads.push(resolvePath(item.cwd ?? cwd, c.path));
      }
    }
  }

  function patched(id, changes, ok, result, at) {
    const e = byId.get(id) ?? add(makeEvent({
      ...at, id, tool: 'apply_patch', outputLine: at.line,
      output: [result.stdout, result.stderr].filter(Boolean).join('\n'),
    }));
    if (ok !== null) e.ok = ok;
    if (result.status === 'declined') e.denied = true;
    if (e.edits.length) return;
    for (const [name, c] of Object.entries(changes ?? {})) {
      const op = { add: 'create', delete: 'delete' }[c?.type] ?? 'update';
      e.edits.push({ path: resolvePath(cwd, name), op });
      if (c?.move_path) e.edits.push({ path: resolvePath(cwd, c.move_path), op: 'create' });
    }
  }

  function called(id, tool, args, output, ok, at) {
    const e = byId.get(id) ?? add(makeEvent({ ...at, id, tool, input: JSON.stringify(args ?? {}), output, outputLine: at.line }));
    if (ok !== null) e.ok = ok;
  }

  // Paginated rollouts log every command a code-mode script ran. Legacy ones log only the script.
  const gaps = [];
  const expanded = meta?.history_mode === 'paginated' ? events : events.flatMap((e) => {
    if (e.script === null || !/tools/i.test(e.script)) return e;
    const commands = !e.denied && literalCommands(e.script);
    if (!commands) {
      gaps.push({ file, line: e.line, hides: 'commands', reason: 'code-mode script: this rollout does not log the commands it ran' });
      return e;
    }
    // Keep the wrapper for tool rules, without matching the same command twice.
    const base = { file, line: e.line, ts: e.ts, tool: 'exec_command' };
    return [{ ...e, script: null }, ...commands.map(({ cmd, workdir }) => shellEvent(base, cmd, workdir, scriptDirs.get(e)))];
  });

  return { format: 'codex', id: meta?.id ?? null, parentId: meta?.parent_thread_id ?? null, cwd: meta?.cwd ?? cwd, events: expanded, gaps, spawns };
}

// Consume the entire script. A matching substring could be a comment, a
// string, or a call that only runs on one path through the program.
function literalCommands(script) {
  const commands = [];
  const results = new Set();
  let pos = 0;
  let newline = false;
  function skipSpace() {
    const space = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)*/y;
    space.lastIndex = pos;
    newline = /[\n\r\u2028\u2029]/.test(space.exec(script)[0]);
    pos = space.lastIndex;
  }
  function take(pattern) {
    pattern.lastIndex = pos;
    const match = pattern.exec(script);
    if (match) { pos = pattern.lastIndex; skipSpace(); }
    return match;
  }
  function commandCall() {
    take(/await\b/y);
    if (!take(/tools\.exec_command\s*\(/y) || !take(/\{/y)) return null;
    const args = new Map();
    do {
      const key = take(/(["']?)([a-zA-Z_$][\w$]*)\1/y)?.[2];
      if (!key || key === '__proto__' || args.has(key) || !take(/:/y)) return null;
      const literal = take(/"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|0|[1-9]\d*|true|false/y)?.[0];
      if (!literal) return null;
      const value = readString(literal);
      if (value === null && (key === 'cmd' || key === 'workdir' || /^['"]/.test(literal))) return null;
      args.set(key, value);
    } while (take(/,/y) && script[pos] !== '}');
    if (!args.has('cmd') || !take(/\}/y) || !take(/\)/y)) return null;
    return { cmd: args.get('cmd'), workdir: args.get('workdir') };
  }

  skipSpace();
  while (pos < script.length) {
    const print = take(/text\s*\(\s*([\w$]+)(?:\.output)?\s*\)/y);
    if (print) {
      if (!results.has(print[1])) return null;
    } else {
      const binding = take(/(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=/y)?.[1];
      if (binding) {
        if (RESERVED.has(binding) || results.has(binding)) return null;
        results.add(binding);
      }
      const wrapped = !binding && take(/text\s*\(/y);
      const grouped = take(/\(/y);
      const command = commandCall();
      if (!command || (grouped && !take(/\)(?:\.output)?/y)) || (wrapped && !take(/\)/y))) return null;
      commands.push(command);
    }
    if (!take(/;+/y) && pos < script.length && (!newline || script[pos] === '(')) return null;
  }
  return commands.length ? commands : null;
}

const RESERVED = new Set((
  'tools text arguments eval await break case catch class const continue debugger default delete do else enum ' +
  'export extends false finally for function if implements import in instanceof interface let new null package ' +
  'private protected public return static super switch this throw true try typeof var void while with yield'
).split(' '));

// Decode common string escapes without evaluating any part of the log.
function readString(literal) {
  if (!/^['"]/.test(literal)) return null;
  const json = literal[0] === '"' ? literal
    : '"' + literal.slice(1, -1).replace(/\\'|\\.|"/g, (s) => s === "\\'" ? "'" : s === '"' ? '\\"' : s) + '"';
  try { return JSON.parse(json); } catch { return null; }
}

/** ["bash", "-lc", "npm test"] -> "npm test" */
function unwrap(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  if (command.length === 3 && /^-l?c$/.test(command[1])) return String(command[2]);
  return command.join(' ');
}
