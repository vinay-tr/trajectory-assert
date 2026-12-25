// Prints the issues in ISSUES.md as one JSON object per line, for publish.sh.
import fs from 'node:fs';

const text = fs.readFileSync(new URL('../ISSUES.md', import.meta.url), 'utf8');
for (const section of text.split(/^## /m).slice(1)) {
  const [title, ...rest] = section.split('\n');
  const labels = rest.find((l) => l.startsWith('Labels: '))?.slice(8);
  if (!labels) throw new Error(`no Labels line: ${title}`);
  const body = rest.filter((l) => !l.startsWith('Labels: ')).join('\n').trim();
  console.log(JSON.stringify({ title: title.trim(), labels, body }));
}
