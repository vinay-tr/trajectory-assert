# Day-one issues

`publish.sh` creates one GitHub issue per `##` section. The `Labels:` line is not part of the body.

## Print GitHub Actions annotations with --github

Labels: enhancement, good first issue

In CI, a failed rule is only visible in the job log. GitHub turns lines like `::error title=no-force-push::ran a forbidden command` into annotations on the run page.

Add a `--github` flag that prints one annotation per finding after the normal report. Use `::warning` for `level: warn`.

- `src/report.js`: a `githubReport(reports)` function. Escape `%`, `\r` and `\n` as `%25`, `%0D` and `%0A`.
- `src/cli.js`: the flag and its help line.
- `test/cli.test.js`: run it on `examples/logs/claude-bad.jsonl`.

Leave out `file=`: the log is not a file in the repository, so GitHub has nothing to attach it to.

## Read literal commands out of Codex code-mode scripts

Labels: enhancement, help wanted

A legacy Codex rollout keeps the text of a code-mode script but not the commands it ran, so every command rule is inconclusive. Many scripts are simple: `await tools.exec_command({cmd: "npm test"})`.

When every `tools.` use in a script is `tools.exec_command` with a plain string literal for `cmd`, outside any loop or condition, the commands are known. Add them as events and skip the gap. In every other case keep today's behaviour.

- `src/codex.js`, where `scripts` becomes `gaps`.
- Leave `ok` as `null`: the log does not say how each command ended.
- Tests: one literal command, a template string (still a gap), a loop (still a gap).

## Run the tests on Windows and macOS

Labels: help wanted

CI runs on Linux only, and nobody has tried the others. Log paths are handled without the host's path rules, but the tests build paths and compare output, so a few may need fixing.

Add `windows-latest` and `macos-latest` to the matrix in `.github/workflows/ci.yml` and fix what breaks. Fix the code if a user would hit the problem, and the test if only the test is wrong.

## Add --latest to check the newest session for this folder

Labels: enhancement, good first issue

After a local run you want to check the session that just ended without looking up its file name.

`trajectory-assert --latest --rules rules.yaml` should pick the most recently modified Claude Code log whose `cwd` is the current directory, and print which file it chose on stderr.

- Look under `~/.claude/projects/*/*.jsonl`. Read the `cwd` field instead of decoding the folder name.
- No match is an `InputError` (exit 2).
- Test with a temporary `HOME`.

Codex can follow in a second pull request.

## New assertion type: max-repeats

Labels: enhancement, good first issue

Agents sometimes get stuck and send the same call again and again. `max-tool-calls` only notices at the very end of the budget.

```yaml
- type: max-repeats
  max: 3
  tool: Bash   # optional
```

It fails when more than `max` calls in a row have the same tool and the same input. Codex `write_stdin` calls with empty `chars` are polling and should not count.

- `src/assertions.js`: a new entry with `options` and `check`.
- `docs/rules.md`: a `## max-repeats` section (a test checks for it), and a row in the README table.
- Tests: exactly `max` repeats passes, one more fails, and another call in between resets the count.

## Detect GitLab tokens in no-secrets-in-output

Labels: enhancement, good first issue

GitLab personal access tokens start with `glpat-`. Add the format to `SECRETS` in `src/redact.js`, following the `gitlab-pat` rule in the [gitleaks config](https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml).

Add a line to the table in the `no-secrets-in-output` test. Build the token at run time, as the others there do, so that secret scanners do not flag the file. Add GitLab to the list in `docs/rules.md`.

## Make --events work with --json

Labels: enhancement, good first issue

`--events` prints text and ignores `--json`. The normalised events are useful to other tools, since both log formats end up in one shape.

With both flags, print `{ "version": 1, "sessions": [{ "file", "format", "id", "gaps", "events" }] }`. The event fields are described in `src/event.js`. Pass `input`, `output`, `command` and `script` through `redact()`, so the export does not leak what the text report hides.

- `src/report.js`, `src/cli.js`, and a test in `test/cli.test.js` for each format.
