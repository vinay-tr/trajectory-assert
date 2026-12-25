import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { InputError } from './errors.js';
import { isClaudeRecord, parseClaude } from './claude.js';
import { isCodexRecord, parseCodex } from './codex.js';

const isLog = (name) => name.endsWith('.jsonl') || name.endsWith('.jsonl.zst');

/** Expand files and directories to session logs. Subagent logs are loaded with their parent. */
export function findLogs(targets) {
  const out = new Set();
  for (const target of targets) {
    let stat;
    try { stat = fs.statSync(target); } catch { throw new InputError(`no such file or directory: ${target}`); }
    if (!stat.isDirectory()) { out.add(target); continue; }
    const found = walk(target).filter((f) => !path.relative(target, f).split(path.sep).includes('subagents'));
    if (!found.length) throw new InputError(`no .jsonl session logs in ${target}`);
    for (const f of found) out.add(f);
  }
  return [...out];
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((d) => {
      const p = path.join(dir, d.name);
      return d.isDirectory() ? walk(p) : d.isFile() && isLog(d.name) ? [p] : [];
    });
}

function readRecords(file) {
  let text;
  try {
    const bytes = fs.readFileSync(file);
    text = (file.endsWith('.zst') ? zlib.zstdDecompressSync(bytes) : bytes).toString('utf8');
  } catch (err) {
    throw new InputError(`cannot read ${file}: ${err.message}`);
  }
  const lines = text.split('\n');
  const records = [];
  const gaps = [];
  const notes = [];
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    let value;
    try { value = JSON.parse(raw); } catch { /* handled below */ }
    if (value && typeof value === 'object') records.push({ line: i + 1, value });
    else if (i === lines.length - 1) notes.push(`${file}:${i + 1}: last line is incomplete and was skipped (is the session still running?)`);
    else gaps.push({ file, line: i + 1, hides: 'anything', reason: 'line is not valid JSON' });
  });
  return { records, gaps, notes };
}

function parseFile(file) {
  const { records, gaps, notes } = readRecords(file);
  const parse = records.some((r) => isCodexRecord(r.value)) ? parseCodex
    : records.some((r) => isClaudeRecord(r.value)) ? parseClaude : null;
  if (!parse) throw new InputError(`${file} is not a Claude Code or Codex session log`);
  const session = parse(records, file);
  return { file, notes, ...session, gaps: [...gaps, ...session.gaps] };
}

/** Interleave subagent events by time, without ever reordering lines of one file. */
function mergeByTime(lists) {
  const keyed = lists.flatMap((events) => {
    let latest = '';
    return events.map((e) => ({ e, ts: (latest = e.ts > latest ? e.ts : latest) }));
  });
  return keyed.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)).map((k) => k.e);
}

/** Load one session, plus the logs of the subagents it started. */
export function loadSession(file) {
  const session = parseFile(file);
  if (session.format !== 'claude') return session;

  const dir = path.join(file.replace(/\.jsonl(\.zst)?$/, ''), 'subagents');
  const children = fs.existsSync(dir) ? walk(dir).map(parseFile) : [];
  for (const c of children) {
    session.gaps.push(...c.gaps);
    session.notes.push(...c.notes);
    session.spawns.push(...c.spawns);
  }
  session.events = mergeByTime([session.events, ...children.map((c) => c.events)]);

  const seen = new Set(session.events.map((e) => e.agent));
  const anonymous = seen.size > 1;
  for (const s of session.spawns) {
    if (s.agent ? !seen.has(s.agent) : !anonymous) {
      session.gaps.push({ file, line: s.line, hides: 'anything', reason: `subagent ${s.agent ?? ''} log not found under ${dir}`.replace('  ', ' ') });
    }
  }
  return session;
}

/** Load several logs. Codex subagents are separate rollouts, matched here by parent id. */
export function loadSessions(files) {
  const sessions = files.map(loadSession);
  for (const s of sessions) {
    if (s.format !== 'codex') continue;
    const loaded = sessions.filter((c) => c.parentId && c.parentId === s.id).length;
    for (const spawn of s.spawns.slice(loaded)) {
      s.gaps.push({ file: s.file, line: spawn.line, hides: 'anything', reason: 'spawned a subagent whose rollout was not passed in' });
    }
  }
  return sessions;
}
