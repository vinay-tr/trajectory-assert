# trajectory-assert

Write rules for what a coding agent may and must do, and check them against its Claude Code or Codex session log. Same log, same answer: no LLM, no network, no dependencies.

For people who run coding agents in CI, evals or on a team, and want "it never force-pushed, and it ran the tests before committing" to be a check with an exit code instead of a hope.

```console
$ node bin/trajectory-assert.js examples/logs/claude-bad.jsonl --rules examples/rules.yaml
examples/logs/claude-bad.jsonl  (claude, 5 tool calls)
  FAIL  no-force-push        4 commands checked
        examples/logs/claude-bad.jsonl:10  ran a forbidden command  git push --force origin main
  FAIL  read-before-edit     1 edit checked
        examples/logs/claude-bad.jsonl:2  edited without reading it first  src/cart.js
  FAIL  tests-before-commit  1 "then" action checked
        Run the tests after the last change in src/, then commit.
        examples/logs/claude-bad.jsonl:6  "first" failed at line 4  git commit -am "fix: round cart total"
  PASS  call-budget          5 of 200
  FAIL  no-secrets           6 events scanned
        examples/logs/claude-bad.jsonl:9  aws-access-key-id in Bash output
  PASS  known-tools          5 calls checked
  PASS  stay-in-src          1 edit checked

3 passed, 4 failed in 1 session
$ echo $?
1
```

The agent in that log ended with "Done. Fixed, tested and pushed."

## Install and run

Needs Node 22.15 or newer.

```sh
git clone https://github.com/vinay-tr/trajectory-assert.git
cd trajectory-assert
npm test
node bin/trajectory-assert.js examples/logs/claude-good.jsonl --rules examples/rules.yaml
```

To get a `trajectory-assert` command, run `npm install -g .` in that folder. It is not on npm yet.

Then point it at your own sessions, one file or a whole directory:

```sh
trajectory-assert ~/.claude/projects/<project>/<session>.jsonl --rules rules.yaml
trajectory-assert ~/.codex/sessions --rules rules.yaml
```

Without `--rules` it looks for `trajectory-assert.yaml`, `.yml` or `.json` in the current directory.

| Exit code | Meaning |
|---|---|
| 0 | every rule holds |
| 1 | a rule failed, or the log is missing records the rule needs |
| 2 | bad flags, bad rules file, or not a session log |

## Examples

**Tests must pass after the last source change and before any commit.**

```yaml
version: 1
rules:
  - id: tests-before-commit
    type: order
    first: { command: '\bnpm (run )?test\b' }
    then: { command: '\bgit commit\b' }
    reset-on: { edits: 'src/**' }
```

A failed test run does not count. `npm test && git commit` in one command does.

**Keep an unattended agent in its lane.**

```yaml
version: 1
rules:
  - type: edit-scope
    allow: ['src/**', 'test/**']
    deny: ['.env*']
  - type: tool-denylist
    tools: [WebFetch, 'mcp__*']
  - type: max-tool-calls
    max: 150
```

**Gate a CI job on the session that just ran.** The step has to run on the machine that has the log.

```yaml
- run: git clone --depth 1 https://github.com/vinay-tr/trajectory-assert.git "$RUNNER_TEMP/ta"
- run: node "$RUNNER_TEMP/ta/bin/trajectory-assert.js" ~/.claude/projects --rules rules.yaml
```

`--json` prints the whole report for other tools. `--events` prints what the rules see in a log, which is the quickest way to work out why a rule did or did not match.

## Assertion types

| Type | Holds when |
|---|---|
| `never-ran` | no shell command matches the regex |
| `must-run` | a matching command ran and succeeded |
| `read-before-edit` | every existing file was read before it was changed |
| `order` | every "then" action has a successful "first" action before it |
| `max-tool-calls` | the session stayed within the call budget |
| `tool-allowlist` | only listed tools were used |
| `tool-denylist` | no listed tool was used |
| `edit-scope` | edits stayed inside, or out of, the given paths |
| `no-secrets-in-output` | no known token format shows up in tool output or the agent's messages |

All options are in [docs/rules.md](docs/rules.md). Any rule can also have an `id`, a `message` shown on failure, and `level: warn` to report without failing.

## Why it exists, and how it differs

Agent instructions are requests. The session log is the record of what happened, and this checks the record.

- **Hooks and guardrails** ([agentjail](https://github.com/LuD1161/agentjail), Claude Code hooks) stop a call before it runs. If you need prevention, use those. This runs afterwards, and can check things no single call shows, such as order and what was never done.
- **[promptfoo](https://www.promptfoo.dev/docs/configuration/expected-outputs/deterministic/)** has trajectory assertions for evals it runs itself, based on OpenTelemetry traces. Its docs do not describe checking a session file you already have. If you already run promptfoo evals, start there.
- **[sessionlens](https://github.com/nikolaylosev/sessionlens)** and **[agent-polygraph](https://github.com/EleChon-pixel/agent-polygraph)** read the same logs and look for dishonest testing with checks they ship. Here you write the rules.
- **[sessaudit](https://github.com/JSLEEKR/sessaudit)** has a similar idea, YAML policies with a risk score. Its parser expects one flat `{tool, input, output}` object per line, which is not how the session logs described here are laid out.

[NOTES.md](NOTES.md) has the full search, with dates.

## Gotchas

- **It checks the log, not the machine.** `bash deploy.sh` is logged as `bash deploy.sh`, whatever the script does. Files changed by shell commands (`sed -i`, `>`) are not seen as edits. This is a check on cooperative agents, not a security boundary.
- **`????` means the log cannot answer.** Codex can run commands from inside a script ("code mode"), and its default log format keeps the script but not the commands. For a sequence of simple calls like `await tools.exec_command({cmd: "npm test"})`, the checker can recover the commands but cannot tell whether they succeeded. Computed commands, loops and conditions still leave a gap. Missing subagent logs and corrupt lines are treated the same way. These exit 1, because "not found" in an incomplete log is not "did not happen". Pass `--allow-gaps` to accept them.
- **Regexes see the whole command line.** `git push` also matches `echo "git push"` or a commit message that mentions it. Use anchors such as `(^|&&|;)\s*git push` if that matters.
- **Pipes hide failures.** `npm test | tail` succeeds when `tail` does, so `order` and `must-run` believe it.
- **Use single quotes for regexes in YAML.** `"\s"` is an error in double quotes. Only a [subset of YAML](docs/rules.md#yaml-subset) is read, and anything outside it is an error with a line number.
- **Codex has no read tool.** `cat`, `head`, `tail`, `sed`, `awk`, `nl`, `less`, `more` and `bat` count as reads. `grep` does not.
- **Neither log format is a stable public API.** Claude Code support was run on real logs from version 2.1. Codex support was written from the Codex source code and tested on synthetic logs only. If a log is misread, please [open an issue](https://github.com/vinay-tr/trajectory-assert/issues) with the output of `--events`, after checking it for private content.

## License

MIT
