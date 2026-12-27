/**
 * The one shape both log formats are turned into.
 *
 * @typedef {object} Event
 * @property {'tool'|'message'|'context'} kind  `context` is a file the user attached.
 * @property {string} tool        Tool name as logged; MCP tools are `mcp__server__tool`.
 * @property {string|null} command  Shell text, when the call ran a shell command.
 * @property {string|null} script   Code-mode source whose inner shell calls were not logged.
 * @property {string[]} reads       Absolute paths the agent was shown.
 * @property {{path: string, op: 'create'|'update'|'delete'|'write'}[]} edits
 *                                  `write` means "created or overwritten, the log does not say".
 * @property {string} input         Arguments as text.
 * @property {string} [repeatInput] Full comparison text when input omits recorded details.
 * @property {boolean} [polling]    Checked for terminal output without sending input.
 * @property {string} output        What the tool returned to the agent.
 * @property {boolean|null} ok      null when the log does not say.
 * @property {boolean} denied       Refused before it ran.
 * @property {string} agent         'main' or a subagent id.
 * @property {string} file
 * @property {number} line          1-based line of the call.
 * @property {number} outputLine    1-based line of the result.
 */

/** @returns {Event} */
export function makeEvent(fields) {
  return {
    kind: 'tool', tool: '', command: null, script: null, reads: [], edits: [], input: '', output: '',
    ok: null, denied: false, agent: 'main', id: null, ts: '', line: 0, outputLine: 0, ...fields,
  };
}

/** Text of a result body: a string, or a list of content blocks. */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
}
