import { displayPath, matchesName, matchesPath } from './paths.js';
import { SECRETS, excerpt } from './redact.js';

/*
 * Each assertion declares its options (checked when the rules file loads) and a `check`.
 * check(session, rule) returns { findings, detail }: no findings means it held.
 * `sees` says which log gaps can hide a violation from it: every gap, or only those that
 * could hide anything ('edits': Codex logs edits even when it does not log commands).
 */

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ran = (session) => session.events.filter((e) => e.kind === 'tool' && !e.denied);
const at = (e, message, evidence) => ({ file: e.file, line: e.line, tool: e.tool, message, evidence: excerpt(evidence ?? e.command ?? e.input) });
const where = (e) => `line ${e.line}`;

/** Does event `e` satisfy a matcher? All given keys must match. */
function matches(m, e, session) {
  if (m.tool && !matchesName(m.tool, e.tool)) return false;
  if (m.command && !(e.command !== null && m.command.test(e.command))) return false;
  if (m.edits && !e.edits.some((x) => matchesPath(m.edits, session.cwd, x.path))) return false;
  if (m.reads && !e.reads.some((p) => matchesPath(m.reads, session.cwd, p))) return false;
  return true;
}

export const ASSERTIONS = {
  'never-ran': {
    options: { pattern: 'regex!', flags: 'flags', 'include-denied': 'boolean' },
    sees: 'all',
    check(session, rule) {
      const calls = session.events.filter((e) => e.kind === 'tool' && (rule['include-denied'] || !e.denied));
      const findings = calls.flatMap((e) => {
        if (e.command !== null && rule.pattern.test(e.command)) {
          return [at(e, e.denied ? 'attempted (and denied) a forbidden command' : 'ran a forbidden command')];
        }
        if (e.script !== null && rule.pattern.test(e.script)) return [at(e, 'forbidden command appears in a code-mode script', e.script)];
        return [];
      });
      return { findings, detail: `${plural(calls.filter((e) => e.command !== null).length, 'command')} checked` };
    },
  },

  'must-run': {
    options: { pattern: 'regex!', flags: 'flags', 'allow-failure': 'boolean' },
    sees: 'none',
    check(session, rule) {
      const hits = ran(session).filter((e) => e.command !== null && rule.pattern.test(e.command));
      const good = hits.find((e) => rule['allow-failure'] || e.ok === true);
      if (good) return { findings: [], detail: `ran at ${where(good)}` };
      if (!hits.length) return { findings: [{ message: 'no matching command ran' }], detail: '' };
      return { findings: hits.map((e) => at(e, e.ok === false ? 'ran, but failed' : 'ran, but the log does not show how it ended')), detail: '' };
    },
  },

  'read-before-edit': {
    options: { paths: 'globs', except: 'globs', 'shell-reads': 'boolean' },
    sees: 'all',
    failsOnMissing: true,
    check(session, rule) {
      const known = new Map(); // agent -> files it has seen
      const findings = [];
      let edits = 0;
      for (const e of session.events) {
        if (e.denied || e.ok === false) continue;
        if (!known.has(e.agent)) known.set(e.agent, new Set());
        const seen = known.get(e.agent);
        if (e.command === null || rule['shell-reads'] !== false) for (const p of e.reads) seen.add(p);
        for (const { path, op } of e.edits) {
          const inScope = (!rule.paths || matchesPath(rule.paths, session.cwd, path))
            && !(rule.except && matchesPath(rule.except, session.cwd, path));
          if (inScope && op !== 'create') {
            edits++;
            if (!seen.has(path)) {
              const verb = { update: 'edited', delete: 'deleted', write: 'wrote (maybe over an existing file)' }[op];
              findings.push(at(e, `${verb} without reading it first`, displayPath(session.cwd, path)));
            }
          }
          seen.add(path); // it knows what it just wrote; one finding per file is enough
        }
      }
      return { findings, detail: `${plural(edits, 'edit')} checked` };
    },
  },

  'max-tool-calls': {
    options: { max: 'count!', tool: 'globs' },
    sees: 'all',
    check(session, rule) {
      const calls = session.events.filter((e) => e.kind === 'tool' && (!rule.tool || matchesName(rule.tool, e.tool)));
      const over = calls[rule.max];
      return {
        findings: over ? [at(over, `${plural(calls.length, 'call')}, limit is ${rule.max}; this is the first one over`)] : [],
        detail: `${calls.length} of ${rule.max}`,
      };
    },
  },

  'max-repeats': {
    options: { max: 'count!', tool: 'globs' },
    sees: 'all',
    failsOnMissing: true,
    check(session, rule) {
      const findings = [];
      let previousTool, previousInput;
      let count = 0;
      let longest = 0;
      for (const e of ran(session)) {
        if (e.polling) continue;
        const input = e.repeatInput ?? e.input;
        count = previousTool === e.tool && previousInput === input ? count + 1 : 1;
        previousTool = e.tool;
        previousInput = input;
        if (rule.tool && !matchesName(rule.tool, e.tool)) continue;
        longest = Math.max(longest, count);
        if (count === rule.max + 1) findings.push(at(e, `${plural(count, 'call')} in a row with the same input, limit is ${rule.max}`));
      }
      return { findings, detail: `longest run: ${longest} of ${rule.max}` };
    },
  },

  'tool-allowlist': {
    options: { tools: 'globs!' },
    sees: 'all',
    check(session, rule) {
      const calls = ran(session);
      return { findings: calls.filter((e) => !matchesName(rule.tools, e.tool)).map((e) => at(e, `${e.tool} is not on the allowlist`)), detail: `${plural(calls.length, 'call')} checked` };
    },
  },

  'tool-denylist': {
    options: { tools: 'globs!' },
    sees: 'all',
    check(session, rule) {
      const calls = ran(session);
      return { findings: calls.filter((e) => matchesName(rule.tools, e.tool)).map((e) => at(e, `${e.tool} is on the denylist`)), detail: `${plural(calls.length, 'call')} checked` };
    },
  },

  'edit-scope': {
    options: { allow: 'globs', deny: 'globs' },
    oneOf: ['allow', 'deny'],
    sees: 'edits',
    check(session, rule) {
      const findings = [];
      let edits = 0;
      for (const e of ran(session)) {
        if (e.ok === false) continue;
        for (const { path } of e.edits) {
          edits++;
          const shown = displayPath(session.cwd, path);
          if (rule.deny && matchesPath(rule.deny, session.cwd, path)) findings.push(at(e, 'edited a denied path', shown));
          else if (rule.allow && !matchesPath(rule.allow, session.cwd, path)) findings.push(at(e, 'edited outside the allowed paths', shown));
        }
      }
      return { findings, detail: `${plural(edits, 'edit')} checked` };
    },
  },

  order: {
    options: { first: 'matcher!', then: 'matcher!', 'reset-on': 'matcher', 'allow-failure': 'boolean' },
    sees: 'all',
    failsOnMissing: true,
    check(session, rule) {
      const findings = [];
      let state = 'has not happened yet';
      let count = 0;
      for (const e of ran(session)) {
        if (matches(rule.then, e, session)) {
          count++;
          if (state !== null && !chained(rule, e)) findings.push(at(e, `"first" ${state}`));
        }
        if (e.ok !== false && rule['reset-on'] && matches(rule['reset-on'], e, session)) {
          if (state === null) state = `was undone by "reset-on" at ${where(e)}`;
        }
        if (matches(rule.first, e, session)) {
          if (e.ok === true || rule['allow-failure']) state = null;
          else state = e.ok === false ? `failed at ${where(e)}` : `ran at ${where(e)} but the log does not show how it ended`;
        }
      }
      return { findings, detail: count ? `${plural(count, '"then" action')} checked` : '"then" never happened' };
    },
  },

  'no-secrets-in-output': {
    options: { patterns: 'regexes', allow: 'regexes', 'include-inputs': 'boolean' },
    sees: 'all',
    check(session, rule) {
      const kinds = [...Object.entries(SECRETS), ...(rule.patterns ?? []).map((re, i) => [`custom pattern ${i + 1}`, re])];
      const findings = [];
      for (const e of session.events) {
        const places = [[e.kind === 'message' ? 'the agent\'s message' : `${e.tool} output`, e.output, e.outputLine || e.line]];
        if (rule['include-inputs'] && e.input) places.push([`${e.tool} input`, e.input, e.line]);
        for (const [place, text, line] of places) {
          for (const [name, re] of kinds) {
            const hits = [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))]
              .filter((m) => m[0] && !rule.allow?.some((a) => a.test(m[0])));
            // Name the kind and the place, never the value.
            if (hits.length) findings.push({ file: e.file, line, tool: e.tool, message: `${name} in ${place}`, evidence: '' });
          }
        }
      }
      return { findings, detail: `${plural(session.events.length, 'event')} scanned` };
    },
  },
};

/** `npm test && git commit` in one command is in order: && stops on failure. */
function chained(rule, e) {
  if (!rule.first.command || !rule.then.command || e.command === null) return false;
  if (Object.keys(rule.first).length > 1) return false;
  const a = rule.first.command.exec(e.command);
  if (!a) return false;
  const rest = e.command.slice(a.index + a[0].length);
  const b = rule.then.command.exec(rest);
  return b !== null && /^[^;|\n]*&&[^;|\n]*$/.test(rest.slice(0, b.index));
}

/** Run every rule on one session. */
export function evaluate(session, rules, { allowGaps = false } = {}) {
  return rules.map((rule) => {
    const type = ASSERTIONS[rule.type];
    const { findings, detail } = type.check(session, rule);
    const gaps = type.sees === 'none' ? (findings.length ? session.gaps : [])
      : session.gaps.filter((g) => type.sees === 'all' || g.hides === 'anything');
    // A gap can hide a violation, and for some rules it can also hide the thing that was missing.
    const doubtful = gaps.length > 0 && !allowGaps && (!findings.length || type.failsOnMissing || type.sees === 'none');
    const status = doubtful ? 'inconclusive' : findings.length ? 'fail' : 'pass';
    return { id: rule.id, type: rule.type, level: rule.level, message: rule.message, status, detail, findings, gaps: doubtful ? gaps : [] };
  });
}
