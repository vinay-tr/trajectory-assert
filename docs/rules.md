# Rules reference

```yaml
version: 1
rules:
  - type: never-ran          # required
    id: no-force-push        # default: the type; must be unique
    level: error             # or warn: report, but do not fail
    message: Ask a human.    # printed when the rule does not hold
    pattern: 'git push.*--force'
```

An unknown key, type or option is an error (exit 2), so a typo cannot switch a rule off.

**Regexes** are JavaScript regexes, searched for anywhere in the text.

**Globs**: `*` stays inside one path segment, `**` crosses segments, `?` is one character. Paths are relative to the directory the session started in; files outside it keep their absolute path. A glob without `/` matches the file name in any directory. Every glob option takes one string or a list.

**Denied calls** (refused by the user, a permission rule or a hook) did not happen, so rules ignore them. The two exceptions are `max-tool-calls`, which counts every attempt, and `never-ran` with `include-denied`.

**Subagents** are part of the session. Claude Code subagent logs are read from `<session>/subagents/` next to the session file. Codex writes a separate rollout for each subagent; pass them together, or pass the directory.

## never-ran

No shell command matches.

- `pattern` (required): regex.
- `flags`: any of `i`, `m`, `s`, `u`.
- `include-denied`: `true` also fails on attempts that were refused.

A command that ran and failed still ran.

## must-run

At least one shell command matches and succeeded.

- `pattern` (required): regex.
- `flags`: any of `i`, `m`, `s`, `u`.
- `allow-failure`: `true` accepts a command that ran and failed.

A command still in the background when the log ends has no known result, and does not count.

## read-before-edit

Each agent read every existing file before changing, overwriting or deleting it. New files are exempt, and so are files the agent wrote earlier.

- `paths`: only check these globs.
- `except`: skip these globs.
- `shell-reads`: `false` stops counting `cat`, `head`, `sed -n` and similar as reads. Leave it on for Codex.

A file the user attached with `@path` counts as read.

## order

Each action matching `then` has an earlier, successful action matching `first`.

- `first` (required): matcher.
- `then` (required): matcher.
- `reset-on`: matcher. After it, `first` has to happen again.
- `allow-failure`: `true` accepts a `first` that failed.

A matcher is a map with one or more of these keys, and all of them must match:

- `tool`: glob on the tool name.
- `command`: regex on the shell command.
- `edits`: glob on files the call changed.
- `reads`: glob on files the call read.

The latest run of `first` is the one that counts. When both are in one shell command, they are in order only if joined by `&&` with no `;`, pipe or newline between them. The rule holds if `then` never happens; add a `must-run` rule if it has to.

## max-tool-calls

- `max` (required): whole number.
- `tool`: only count tools matching these globs.

Subagent calls count.

## max-repeats

Limit consecutive calls to the same tool with exactly the same input text. Argument order and any whitespace kept by the parser matter. Results can differ.

- `max` (required): whole number, 0 or more. The first call counts, so `max: 3` flags the fourth call in each run.
- `tool`: only report runs matching these tool name globs.

A different tool or input starts a new run, even if the tool is outside the filter. Messages, denied calls and Codex `write_stdin` polls with `chars: ""` neither count nor break a run. A gap can hide an intervening call, so the result is inconclusive unless you use `--allow-gaps`.

For Codex local shell calls the rule compares the full action. When only the harness logged a command or patch, it compares the command and working directory or the recorded changes.

## tool-allowlist

- `tools` (required): globs. Any other tool fails.

Names are as logged and case-sensitive, for example `Bash` in Claude Code and `exec_command` in Codex. MCP tools are `mcp__server__tool` in both.

## tool-denylist

- `tools` (required): globs. Any matching tool fails.

## edit-scope

At least one of:

- `allow`: every edited file must match.
- `deny`: no edited file may match. Wins over `allow`.

Edits are those made with the edit tools and `apply_patch`. Files changed by other shell commands are not seen.

## no-secrets-in-output

No known secret format appears in tool results or the agent's messages. The report names the kind and the line, never the value.

- `patterns`: extra regexes to look for.
- `allow`: regexes for matches to ignore, such as documented example keys.
- `include-inputs`: `true` also scans tool arguments.

Built in: AWS access key IDs, GitHub, Anthropic, OpenAI, Slack, Google, Stripe and npm tokens, and private key blocks. Formats follow [gitleaks](https://github.com/gitleaks/gitleaks). It finds known formats only, and only in text the log kept: both agents shorten very long output.

## YAML subset

Supported: block maps and lists, one-line `[lists]` and `{maps}`, plain and quoted scalars, `|` and `|-` text, comments. Not supported, and always an error: anchors, aliases, tags, `>` text, values that continue on the next line, several documents in one file. JSON rules files work too.
