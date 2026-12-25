import fs from 'node:fs';
import { ASSERTIONS } from './assertions.js';
import { InputError } from './errors.js';
import { parseYaml } from './yaml.js';

export const DEFAULT_FILES = ['trajectory-assert.yaml', 'trajectory-assert.yml', 'trajectory-assert.json'];

const COMMON = ['id', 'type', 'message', 'level'];

function compile(pattern, flags, where) {
  if (typeof pattern !== 'string' || pattern === '') throw new InputError(`${where} must be a non-empty regex string`);
  try { return new RegExp(pattern, flags); } catch (err) { throw new InputError(`${where}: ${err.message}`); }
}

function strings(value, where) {
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || !list.every((v) => typeof v === 'string' && v !== '')) {
    throw new InputError(`${where} must be a string or a non-empty list of strings`);
  }
  return list;
}

const READ = {
  regex: (v, where, rule) => compile(v, rule.flags ?? '', where),
  regexes: (v, where) => strings(v, where).map((s, i) => compile(s, '', `${where}[${i}]`)),
  globs: strings,
  flags(v, where) {
    if (typeof v !== 'string' || !/^[imsu]*$/.test(v)) throw new InputError(`${where} may only contain i, m, s and u`);
    return v;
  },
  boolean(v, where) {
    if (typeof v !== 'boolean') throw new InputError(`${where} must be true or false`);
    return v;
  },
  count(v, where) {
    if (!Number.isInteger(v) || v < 0) throw new InputError(`${where} must be a whole number, 0 or more`);
    return v;
  },
  matcher(v, where) {
    const kinds = { tool: 'globs', command: 'regex', edits: 'globs', reads: 'globs' };
    if (!isMap(v) || !Object.keys(v).length) throw new InputError(`${where} must be a map with one or more of: ${Object.keys(kinds).join(', ')}`);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      if (!Object.hasOwn(kinds, k)) throw new InputError(`${where}: unknown key "${k}" (use ${Object.keys(kinds).join(', ')})`);
      return [k, READ[kinds[k]](x, `${where}.${k}`, {})];
    }));
  },
};

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Check a parsed rules document and compile it. Any mistake is an error: a typo must not disable a rule. */
export function compileRules(doc) {
  if (!isMap(doc)) throw new InputError('rules file must be a map with "version: 1" and "rules:"');
  for (const k of Object.keys(doc)) if (k !== 'version' && k !== 'rules') throw new InputError(`unknown top-level key "${k}"`);
  if (doc.version !== 1) throw new InputError('rules file must say "version: 1"');
  if (!Array.isArray(doc.rules) || !doc.rules.length) throw new InputError('"rules" must be a non-empty list');

  const ids = new Set();
  return doc.rules.map((raw, i) => {
    let where = `rules[${i}]`;
    if (!isMap(raw)) throw new InputError(`${where} must be a map`);
    if (!Object.hasOwn(ASSERTIONS, raw.type)) {
      throw new InputError(`${where}: unknown type "${raw.type}" (known: ${Object.keys(ASSERTIONS).join(', ')})`);
    }
    const { options, oneOf } = ASSERTIONS[raw.type];
    const id = raw.id ?? raw.type;
    if (typeof id !== 'string' || id === '') throw new InputError(`${where}.id must be a string`);
    if (ids.has(id)) throw new InputError(`${where}: duplicate id "${id}"; give each rule its own id`);
    ids.add(id);
    where = `rule "${id}"`;
    const rule = { id, type: raw.type, level: raw.level ?? 'error', message: raw.message ?? null };
    if (!['error', 'warn'].includes(rule.level)) throw new InputError(`${where}: level must be error or warn`);
    if (rule.message !== null && typeof rule.message !== 'string') throw new InputError(`${where}: message must be a string`);

    for (const key of Object.keys(raw)) {
      if (!COMMON.includes(key) && !Object.hasOwn(options, key)) {
        throw new InputError(`${where}: unknown option "${key}" (${raw.type} takes: ${Object.keys(options).join(', ')})`);
      }
    }
    // Flags first: the regex next to them needs them.
    for (const [key, kind] of Object.entries(options).sort(([a], [b]) => (b === 'flags') - (a === 'flags'))) {
      if (raw[key] === undefined) {
        if (kind.endsWith('!')) throw new InputError(`${where}: "${key}" is required`);
      } else rule[key] = READ[kind.replace('!', '')](raw[key], `${where}: ${key}`, rule);
    }
    if (oneOf && !oneOf.some((k) => rule[k])) throw new InputError(`${where}: needs ${oneOf.join(' or ')}`);
    return rule;
  });
}

export function loadRules(file) {
  if (!file) {
    file = DEFAULT_FILES.find((f) => fs.existsSync(f));
    if (!file) throw new InputError(`no rules file: pass --rules <file> or create ${DEFAULT_FILES[0]}`);
  }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { throw new InputError(`cannot read ${file}: ${err.message}`); }
  try {
    if (!file.endsWith('.json')) return compileRules(parseYaml(text));
    let doc;
    try { doc = JSON.parse(text); } catch (err) { throw new InputError(`invalid JSON: ${err.message}`); }
    return compileRules(doc);
  } catch (err) {
    if (err instanceof InputError) throw new InputError(`${file}: ${err.message}`);
    throw err;
  }
}
