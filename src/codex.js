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
  const scripts = [];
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
      if (e.script !== null) scripts.push(e);
    } else if (p.type === 'local_shell_call') {
      if (byId.has(p.call_id)) continue;
      const e = add(shellEvent({ ...at, id: p.call_id, tool: 'local_shell' }, unwrap(p.action?.command), p.action?.working_directory));
      e.repeatInput = JSON.stringify(p.action);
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
      if (tool === 'exec') e.script = e.input;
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
      if (args.chars === '') e.polling = true;
      if (args.chars) e.command = String(args.chars); // typed into a live shell
    }
    return e;
  }

  function shellEvent(base, command, workdir) {
    const dir = workdir ? resolvePath(cwd, workdir) : cwd;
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
      const e = called(item.id, item.namespace ? `${item.namespace}__${item.tool}` : item.tool, item.arguments, '', null, at);
      if ((!item.namespace || item.namespace === 'functions') && item.tool === 'write_stdin' && item.arguments?.chars === '') e.polling = true;
    } else if (item?.type === 'CommandExecution' && item.source !== 'user_shell') {
      let e = byId.get(item.id);
      if (!e) {
        e = add(shellEvent({ ...at, id: item.id, tool: 'exec_command' }, unwrap(item.command), item.cwd));
        e.repeatInput = JSON.stringify({ command: item.command, cwd: item.cwd });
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
      ...at, id, tool: 'apply_patch', outputLine: at.line, repeatInput: JSON.stringify(changes),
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
    return e;
  }

  // Paginated rollouts log every command a code-mode script ran. Legacy ones log only the script.
  const gaps = meta?.history_mode === 'paginated' ? [] : scripts
    .filter((e) => /tools/i.test(e.script))
    .map((e) => ({ file, line: e.line, hides: 'commands', reason: 'code-mode script: this rollout does not log the commands it ran' }));

  return { format: 'codex', id: meta?.id ?? null, parentId: meta?.parent_thread_id ?? null, cwd: meta?.cwd ?? cwd, events, gaps, spawns };
}

/** ["bash", "-lc", "npm test"] -> "npm test" */
function unwrap(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  if (command.length === 3 && /^-l?c$/.test(command[1])) return String(command[2]);
  return command.join(' ');
}
