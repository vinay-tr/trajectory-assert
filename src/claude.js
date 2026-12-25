// Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl
import { makeEvent, textOf } from './event.js';
import { resolvePath } from './paths.js';
import { shellReads } from './shell.js';

const SHELLS = new Set(['Bash', 'PowerShell', 'Monitor']);
const EDITORS = { Edit: 'update', MultiEdit: 'update', NotebookEdit: 'update', Write: 'write' };
const SPAWNERS = new Set(['Agent', 'Task']);

// How Claude Code words a refusal. A command that ran and failed starts with "Exit code N",
// so command output cannot pose as one of these.
const DENIED = [
  'Permission to use ',
  'Claude requested permissions ',
  "The user doesn't want to proceed with this tool use",
  "The user doesn't want to take this action",
  'This Bash command contains multiple operations',
  '<tool_use_error>',
];
const isDenial = (text) => DENIED.some((p) => text.startsWith(p)) || /^PreToolUse:\S+ hook error: /.test(text);

export const isClaudeRecord = (r) =>
  (r.type === 'user' || r.type === 'assistant') && r.message !== null && typeof r.message === 'object';

export function parseClaude(records, file) {
  const events = [];
  const byId = new Map();
  const spawns = [];
  let cwd = null;
  let id = null;

  for (const { line, value: r } of records) {
    if (r.type === 'attachment' && r.attachment?.type === 'file' && typeof r.attachment.filename === 'string') {
      // The user typed @path, so the agent was shown the file without calling Read.
      const agent = r.agentId ?? 'main';
      events.push(makeEvent({ kind: 'context', file, line, ts: r.timestamp ?? '', agent, reads: [resolvePath(r.cwd ?? cwd, r.attachment.filename)] }));
    }
    if (!isClaudeRecord(r)) continue;
    cwd ??= r.cwd ?? null;
    id ??= r.sessionId ?? null;
    const agent = r.agentId ?? (r.isSidechain ? 'subagent' : 'main');
    const at = { file, line, ts: r.timestamp ?? '', agent };
    const blocks = Array.isArray(r.message.content) ? r.message.content : [{ type: 'text', text: r.message.content }];

    for (const b of blocks) {
      if (r.type === 'assistant' && b?.type === 'text' && b.text) {
        events.push(makeEvent({ ...at, kind: 'message', output: b.text, outputLine: line }));
      } else if (r.type === 'assistant' && b?.type === 'tool_use') {
        if (byId.has(b.id)) continue; // resumed sessions can repeat history
        const e = toolCall(b, r.cwd ?? cwd, at);
        byId.set(b.id, e);
        events.push(e);
      } else if (r.type === 'user' && b?.type === 'tool_result') {
        const e = byId.get(b.tool_use_id);
        if (e && !e.outputLine) toolResult(e, b, r.toolUseResult, line, spawns);
      }
    }
  }
  return { format: 'claude', id, parentId: null, cwd, events, gaps: [], spawns };
}

function toolCall(block, cwd, at) {
  const input = block.input ?? {};
  const e = makeEvent({ ...at, id: block.id, tool: block.name, input: JSON.stringify(input) });
  const target = input.file_path ?? input.notebook_path;
  if (SHELLS.has(block.name) && typeof input.command === 'string') {
    e.command = input.command;
    e.reads = shellReads(input.command, cwd);
  } else if (typeof target === 'string') {
    const p = resolvePath(cwd, target);
    if (EDITORS[block.name]) e.edits = [{ path: p, op: EDITORS[block.name] }];
    else if (block.name === 'Read') e.reads = [p];
  }
  return e;
}

function toolResult(e, block, detail, line, spawns) {
  e.output = textOf(block.content);
  e.outputLine = line;
  e.denied = block.is_error === true && isDenial(e.output);
  // A backgrounded command has returned, but nobody knows yet how it ended.
  e.ok = detail?.backgroundTaskId ? null : block.is_error !== true;
  if (e.tool === 'Write') {
    const created = detail?.type === 'create' || e.output.startsWith('File created successfully');
    const updated = detail?.type === 'update';
    for (const edit of e.edits) edit.op = created ? 'create' : updated ? 'update' : 'write';
  }
  if (SPAWNERS.has(e.tool) && !e.denied && e.ok !== false) spawns.push({ line: e.line, agent: detail?.agentId ?? null });
}
