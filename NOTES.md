# Notes

## Prior art

Searched on 2026-12-25: GitHub repository search (only three queries got through before the anonymous rate limit), npm search, two PyPI package pages, and six differently worded web searches. Packagist was not searched. Stars are as of that day.

| Project | Stars | Last commit | What it does | Overlap |
|---|---|---|---|---|
| [promptfoo](https://github.com/promptfoo/promptfoo) | 28,842 | not checked | Eval runner with `trajectory:*` assertions | Assertions need OpenTelemetry traces from an eval it runs. The docs read (deterministic, tracing, coding agents, both agent providers) do not mention checking an existing session file |
| [agentjail](https://github.com/LuD1161/agentjail) | 107 | 2026-09-23 | Policy hooks and sandbox | Blocks calls live. Reads transcripts for cost reports only, as far as its docs show |
| [agentverify](https://github.com/simukappu/agentverify) | 8 | PyPI 2026-12-12 | pytest assertions on recorded LLM calls | For agents you build. Its PyPI page does not mention Claude Code or Codex |
| [sessionlens](https://github.com/nikolaylosev/sessionlens) | 2 | 2026-12-24 | Reviews Claude Code, Codex and Cursor logs for test honesty | Same logs, CI exit code. Its `--rules` file sets severities and switches its own checks off; no user-written assertions found |
| [agent-polygraph](https://github.com/EleChon-pixel/agent-polygraph) | 1 | 2026-11-04 | Did a test pass after the last edit? | Same logs, one question |
| [assay](https://github.com/1Ash0/assay) | 0 | 2026-11-04 | Audits whether Claude Code telemetry is complete | Has `assert --rules`, but the rules are about capture quality, not agent behaviour. Claude Code only |
| [sessaudit](https://github.com/JSLEEKR/sessaudit) | 0 | 2026-04-09, one commit | YAML security policies with a risk score | Closest idea. From its source, the parser reads flat `{tool, input, output}` lines, not real session logs. No ordering or read-before-edit |
| [tool-call-replay](https://pypi.org/project/tool-call-replay/) | not checked | PyPI 2026-07-13 | YAML assertions on a normalised trace | No importer for either log format |
| [ai-lint](https://github.com/Telomelonia/ai-lint) | not checked | not checked | Plain-English rules over Claude Code logs | Per a search summary, verdicts come from a model |
| [ctxlint](https://github.com/YawLabs/ctxlint) | not checked | npm 2026-12-24 | Lints agent context files, with some session checks | Fixed checks |

Verdict: nothing with real use covers user-written, deterministic assertions over both logs, so this was built. sessionlens is the one to watch: it is very active and already parses both formats.

## Decisions

- **Plain JavaScript, not TypeScript.** Node refuses to strip types from files under `node_modules`, so an installed `.ts` CLI would not start.
- **Own YAML reader.** Zero dependencies, and YAML is what people expect for rules. It reads a subset and rejects the rest. It was fuzzed against the `yaml` npm package on 400,000 random inputs: everything it accepted (169,779) parsed the same. The fuzzer is not in the repo.
- **Three results, not two.** Missing records make a rule `inconclusive`, which exits 1. A check that turns green because the evidence is missing is worse than no check.
- **Codex code mode.** In `codex-rs/rollout/src/policy.rs` (commit `f8cc658`), legacy rollouts drop `ExecCommandEnd` events, while paginated ones keep a completed item for each command. So a code-mode script is a gap only in legacy rollouts. Patches and MCP calls are logged in both.
- **Denied calls did not happen.** Claude Code has no separate field for this, so refusals are recognised by their wording, taken from Claude Code 2.1.316 and local logs. If the wording changes, a denied call counts as having run, which is the safe direction for `never-ran`.
- **One finding per file for `read-before-edit`**, since the agent knows the file after its first edit.
- **Secret formats** follow gitleaks' default config, slightly loosened.

## What was tested on what

- Claude Code: the test suite, plus a run over 23 real local sessions (no crashes, no gaps). None of that data is in the repo.
- Codex: synthetic logs only, written from the Codex source. No real rollout was available.
- Node 22.15.0, 22.24.0, 24.20.0 and 26.15.1 on Linux. Not tried on macOS or Windows.

## Later

- npm release, then `npx trajectory-assert`.
- Logs from other agents (Gemini CLI, Cursor), once someone needs one.
- Seeing file changes made by shell commands. Claude Code logs some of this.
- Splitting commands so that a regex can target one simple command and skip quoted text.

## Decisions for Vinay

- **npm name.** `trajectory-assert` was free on 2026-12-25. Nothing was published. The README says to install from a clone; change that if you publish.
- **Try it on a real Codex log** before announcing Codex support loudly. `--events` shows quickly whether it was read right.
- **`????` exits 1 by default.** Strict, and it will annoy Codex code-mode users. The alternative is to make `--allow-gaps` the default.
- **Private vulnerability reporting** is what SECURITY.md points to. `publish.sh` switches it on; check it under Settings if that step prints a warning.
