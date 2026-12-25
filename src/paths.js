import path from 'node:path';

const WINDOWS = /^([A-Za-z]:[\\/]|\\\\)/;

/** Resolve `p` against `cwd` without touching the disk. Logs may come from another OS. */
export function resolvePath(cwd, p) {
  p = fromUri(p);
  cwd = cwd && fromUri(cwd);
  if (WINDOWS.test(p) || (cwd && WINDOWS.test(cwd))) return path.win32.resolve(cwd || 'C:\\', p).replaceAll('\\', '/');
  return path.posix.resolve(cwd || '/', p);
}

/** Codex writes some paths as file:// URIs. */
function fromUri(p) {
  if (!p.startsWith('file://')) return p;
  const bare = p.slice(7).replace(/^\/(?=[A-Za-z]:)/, '');
  try { return decodeURIComponent(bare); } catch { return bare; }
}

/** Path relative to the session root when inside it, else absolute. */
export function displayPath(root, p) {
  const r = root && resolvePath(root, '.');
  return r && p.startsWith(r === '/' ? r : `${r}/`) ? p.slice(r === '/' ? 1 : r.length + 1) : p;
}

const cache = new Map();

/** `*` stays inside a segment, `**` crosses segments, `?` is one character. */
export function globToRegExp(glob) {
  let re = cache.get(glob);
  if (re) return re;
  let src = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) { src += '(?:.*/)?'; i += 2; }
    else if (glob.startsWith('**', i)) { src += '.*'; i++; }
    else if (glob[i] === '*') src += '[^/]*';
    else if (glob[i] === '?') src += '[^/]';
    else src += glob[i].replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  }
  re = new RegExp(`^${src}$`, 's');
  cache.set(glob, re);
  return re;
}

/** A glob without "/" matches the file name anywhere, like .gitignore. */
export function matchesPath(globs, root, p) {
  const shown = displayPath(root, p);
  return globs.some((g) => {
    const re = globToRegExp(g);
    return re.test(g.includes('/') ? shown : shown.slice(shown.lastIndexOf('/') + 1)) || (g.startsWith('/') && re.test(p));
  });
}

export const matchesName = (globs, name) => globs.some((g) => globToRegExp(g).test(name));
