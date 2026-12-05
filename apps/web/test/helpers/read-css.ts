import { readFileSync } from 'node:fs';

/** Read a CSS entry file and recursively inline its local `./styles/*.css` @imports in order. */
export function readBundledCss(entryUrl: URL): string {
  const source = readFileSync(entryUrl, 'utf8');
  return source.replace(/@import\s+['"](\.\/styles\/[^'"]+\.css)['"];?/g, (_, rel: string) => {
    const childUrl = new URL(rel, entryUrl);
    return readBundledCss(childUrl);
  });
}
