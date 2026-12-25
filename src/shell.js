// Just enough shell reading to answer "which files did this command print?".
// It is a heuristic and only ever used to give an agent credit for a read.
import { resolvePath } from './paths.js';

const READERS = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'nl', 'sed', 'awk']);

/** Split into simple commands, each a list of words. */
export function splitCommands(text) {
  const commands = [];
  let words = [];
  let word = null;
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      word ??= '';
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === '\\') i++;
        word += text[i] ?? '';
      }
    } else if (c === '\\') {
      i++;
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '');
    } else if (c === ';' || c === '|' || c === '\n' || (c === '&' && text[i - 1] !== '>' && text[i + 1] !== '>')) endCommand();
    else if (c === ' ' || c === '\t') endWord();
    else if (c === '#' && word === null) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; }
    else word = (word ?? '') + c;
  }
  endCommand();
  return commands;
}

/** Absolute paths a command printed to the agent, as far as we can tell. */
export function shellReads(command, cwd) {
  if (command.includes('<<')) command = command.slice(0, command.indexOf('<<'));
  const out = [];
  for (const words of splitCommands(command)) {
    let i = 0;
    while (/^[A-Za-z_]\w*=/.test(words[i] ?? '') || words[i] === 'sudo') i++;
    const program = words[i]?.slice(words[i].lastIndexOf('/') + 1);
    const args = words.slice(i + 1);
    if (program === 'cd' && args[0]) { cwd = resolvePath(cwd, args[0]); continue; }
    if (!READERS.has(program)) continue;
    // `sed -i` edits, and output sent to a file was never shown to the agent.
    if (program === 'sed' && args.some((a) => /^(-[a-zA-Z]*i|--in-place)/.test(a))) continue;
    if (args.some((a) => /^1?>/.test(a))) continue;
    for (const a of args) if (a && !a.startsWith('-') && !/^\d*[<>]/.test(a)) out.push(resolvePath(cwd, a));
  }
  return out;
}

/** File operations in an apply_patch body. */
export function patchEdits(patch, cwd) {
  const edits = [];
  for (const m of patch.matchAll(/^\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)) {
    const op = { 'Add File': 'create', 'Update File': 'update', 'Delete File': 'delete', 'Move to': 'create' }[m[1]];
    edits.push({ path: resolvePath(cwd, m[2]), op });
  }
  return edits;
}
