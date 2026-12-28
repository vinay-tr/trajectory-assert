import { excerpt, redact } from './redact.js';

const LABEL = { pass: 'PASS', fail: 'FAIL', inconclusive: '????', warn: 'WARN' };
const MAX_FINDINGS = 5;

const label = (r) => (r.status !== 'pass' && r.level === 'warn' ? LABEL.warn : LABEL[r.status]);

export function summarize(reports) {
  const all = reports.flatMap((r) => r.results);
  const errors = all.filter((r) => r.level === 'error');
  const count = (list, status) => list.filter((r) => r.status === status).length;
  return {
    sessions: reports.length,
    passed: count(all, 'pass'),
    failed: count(errors, 'fail'),
    inconclusive: count(errors, 'inconclusive'),
    warnings: all.filter((r) => r.level === 'warn' && r.status !== 'pass').length,
  };
}

export const isOk = (summary) => summary.failed === 0 && summary.inconclusive === 0;

export function textReport(reports) {
  const out = [];
  for (const { session, results } of reports) {
    const calls = session.events.filter((e) => e.kind === 'tool').length;
    out.push(`${session.file}  (${session.format}, ${calls} tool call${calls === 1 ? '' : 's'})`);
    for (const n of session.notes) out.push(`  note: ${n}`);
    const width = Math.max(...results.map((r) => r.id.length));
    for (const r of results) {
      out.push(`  ${label(r)}  ${r.id.padEnd(width)}  ${r.status === 'inconclusive' ? 'inconclusive: the log has gaps' : r.detail}`.trimEnd());
      if (r.status !== 'pass' && r.message) out.push(`        ${excerpt(r.message, 300)}`);
      for (const f of r.findings.slice(0, MAX_FINDINGS)) {
        out.push(`        ${[f.file && `${f.file}:${f.line}`, f.message, f.evidence].filter(Boolean).join('  ')}`);
      }
      if (r.findings.length > MAX_FINDINGS) out.push(`        ... and ${r.findings.length - MAX_FINDINGS} more (--json lists all)`);
      for (const g of r.gaps.slice(0, MAX_FINDINGS)) out.push(`        ${g.file}:${g.line}  ${g.reason}`);
      if (r.gaps.length > MAX_FINDINGS) out.push(`        ... and ${r.gaps.length - MAX_FINDINGS} more gaps`);
    }
    out.push('');
  }
  const s = summarize(reports);
  const parts = [`${s.passed} passed`, `${s.failed} failed`];
  if (s.inconclusive) parts.push(`${s.inconclusive} inconclusive`);
  if (s.warnings) parts.push(`${s.warnings} warning${s.warnings === 1 ? '' : 's'}`);
  out.push(`${parts.join(', ')} in ${s.sessions} session${s.sessions === 1 ? '' : 's'}`);
  return `${out.join('\n')}\n`;
}

// GitHub workflow command data and properties have different escaping rules.
// Escape percent first, then the line breaks, and (for properties) delimiters.
const escapeData = (value) => redact(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (value) => escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** One GitHub Actions annotation for each finding; never attach the session log as a source file. */
export function githubReport(reports) {
  const out = [];
  for (const { results } of reports) {
    for (const r of results) {
      const command = r.level === 'warn' ? 'warning' : 'error';
      for (const f of r.findings) {
        out.push(`::${command} title=${escapeProperty(r.id)}::${escapeData(f.message)}`);
      }
    }
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

export function jsonReport(reports) {
  const summary = summarize(reports);
  return `${JSON.stringify({
    version: 1,
    ok: isOk(summary),
    summary,
    sessions: reports.map(({ session: s, results }) => ({
      file: s.file,
      format: s.format,
      id: s.id,
      toolCalls: s.events.filter((e) => e.kind === 'tool').length,
      notes: s.notes,
      gaps: s.gaps,
      results,
    })),
  }, null, 2)}\n`;
}

/** What the rules see, one line per event. For writing and debugging rules. */
export function eventsReport(sessions) {
  const out = [];
  for (const s of sessions) {
    out.push(`${s.file}  (${s.format})`);
    for (const e of s.events) {
      if (e.kind === 'message') continue;
      const state = e.denied ? 'denied' : e.ok === true ? 'ok' : e.ok === false ? 'failed' : '-';
      const what = e.kind === 'context' ? 'attached by user' : e.command ?? e.input;
      out.push([String(e.line).padStart(6), state.padEnd(6), e.agent === 'main' ? '' : `[${e.agent}]`, e.tool, excerpt(what, 90)].filter(Boolean).join('  '));
      for (const p of e.reads) out.push(`${' '.repeat(16)}reads  ${p}`);
      for (const x of e.edits) out.push(`${' '.repeat(16)}${x.op}  ${x.path}`);
    }
    for (const g of s.gaps) out.push(`   gap  ${g.file}:${g.line}  hides ${g.hides}: ${g.reason}`);
  }
  return `${out.join('\n')}\n`;
}
