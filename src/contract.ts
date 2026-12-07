import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export const referencePath = 'skills/daleui/components.md';

/** Select a generated level-two section, not headings inside story code fences. */
export function componentReference(markdown: string, component: string): string | undefined {
  let start = -1, fence = '';
  for (const line of markdown.matchAll(/^.*$/gm)) {
    const text = line[0].trimEnd();
    if (fence) {
      if (text.trim() === fence) fence = '';
      continue;
    }
    const delimiter = /^(`{3,}|~{3,})/.exec(text);
    if (delimiter) { fence = delimiter[1]; continue; }
    if (!text.startsWith('## ')) continue;
    if (start !== -1) return markdown.slice(start, line.index).trimEnd();
    if (text.slice(3) === component) start = line.index;
  }
  return start === -1 ? undefined : markdown.slice(start).trimEnd();
}

// Pass the installed package directory so a consumer never reads a different release from main.
if (import.meta.main) {
  const [dir, name] = process.argv.slice(2);
  if (!dir || !name) throw Error('Usage: bun run contract <daleui-package-directory> <component>');
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  if (pkg.name !== 'daleui' || !pkg.version) throw Error('Expected a versioned daleui package');
  const reference = componentReference(await readFile(join(dir, referencePath), 'utf8'), name);
  if (!reference) throw Error(`No documented ${name} contract in daleui@${pkg.version}`);
  console.log(JSON.stringify({package: pkg.name, version: pkg.version, component: name, source: referencePath, reference}));
}
