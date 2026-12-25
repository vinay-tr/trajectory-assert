# Contributing

Setup is `git clone`, then `npm test`. There is nothing to install.

## What gets merged quickly

- A log that is misread, fixed, with a small synthetic log line in the test that shows it.
- A new secret format with a public source for the format and a test that builds the token at run time.
- A new assertion type that is deterministic, needs only the log, and comes with tests for pass, fail and one tricky case, plus a section in `docs/rules.md`.
- Clearer error messages and docs.
- Anything in the issue list. Comment first if it will take you more than an evening.

## What gets closed

- Runtime dependencies.
- Anything that calls a model or the network.
- Rules that guess. If the log cannot answer, the result is `inconclusive`, not a pass.
- Real session logs, even trimmed. They hold private code and paths. Write a synthetic one.
- Blocking calls before they run. That is a hook's job.
- Reformatting or restructuring with no change in behaviour.

One change per pull request. Say what you ran.
