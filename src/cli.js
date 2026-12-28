import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { ASSERTIONS, evaluate } from './assertions.js';
import { DEFAULT_FILES, loadRules } from './config.js';
import { InputError } from './errors.js';
import { findLogs, loadSessions } from './load.js';
import { eventsReport, githubReport, isOk, jsonReport, summarize, textReport } from './report.js';

const HELP = `trajectory-assert: run assertion rules over Claude Code and Codex session logs

Usage:
  trajectory-assert <log.jsonl | directory>... [--rules <file>]
  trajectory-assert --events <log.jsonl | directory>...

Options:
  -r, --rules <file>   YAML or JSON rules (default: ${DEFAULT_FILES[0]} in the current directory)
      --json           Print the full report as JSON
      --github         Append GitHub Actions annotations to the text report
      --events         Print what the rules see in a log, and exit
      --allow-gaps     Do not fail a rule only because the log is missing records
  -h, --help
  -v, --version

Assertion types: ${Object.keys(ASSERTIONS).join(', ')}

Exit codes: 0 all rules hold, 1 a rule failed or is inconclusive, 2 bad input
`;

/** @returns {number} exit code */
export function main(argv, stdout = process.stdout, stderr = process.stderr) {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
          rules: { type: 'string', short: 'r' },
          json: { type: 'boolean' },
          github: { type: 'boolean' },
          events: { type: 'boolean' },
          'allow-gaps': { type: 'boolean' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean', short: 'v' },
        },
      });
    } catch (err) {
      throw new InputError(err.message);
    }
    const { values, positionals } = parsed;
    if (values.help) { stdout.write(HELP); return 0; }
    if (values.version) {
      stdout.write(`${JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version}\n`);
      return 0;
    }
    if (!positionals.length) throw new InputError('no session log given (see --help)');

    if (values.github && (values.json || values.events)) throw new InputError('--github cannot be combined with --json or --events');

    const rules = values.events ? null : loadRules(values.rules);
    const sessions = loadSessions(findLogs(positionals));
    if (values.events) { stdout.write(eventsReport(sessions)); return 0; }

    const reports = sessions.map((session) => ({ session, results: evaluate(session, rules, { allowGaps: values['allow-gaps'] }) }));
    stdout.write(values.json ? jsonReport(reports) : textReport(reports));
    if (values.github) stdout.write(githubReport(reports));
    return isOk(summarize(reports)) ? 0 : 1;
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    stderr.write(`trajectory-assert: ${err.message}\n`);
    return 2;
  }
}
