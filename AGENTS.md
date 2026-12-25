# For coding agents working in this repo

- Run `npm test` before you commit. It needs no network, keys or install.
- Plain JavaScript (ES modules), Node 22.15+, no runtime or dev dependencies. Not TypeScript: Node will not run `.ts` files from `node_modules`.
- Flow: `load.js` reads files, `claude.js` / `codex.js` turn them into the events in `event.js`, `assertions.js` checks events, `report.js` prints. Format details stay in the two parsers; assertions never look at raw records.
- When a log lacks information, add a gap (`session.gaps`). Never let missing data turn into a pass.
- To add an assertion type, add an entry to `ASSERTIONS` with its `options`, then a `## type` section in `docs/rules.md`. A test checks that every option is documented.
- The demo in `README.md` is compared with real output by a test. Paste the new output if you change the format.
- Never commit a real session log or anything shaped like a live token. Build tokens in tests at run time.
