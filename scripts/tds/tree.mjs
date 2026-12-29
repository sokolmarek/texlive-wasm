// The TeX tree of engine-artifacts/ for the smoke tests: the whole one, or only what
// some bundles hold.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { lsR } from '../ls-r.mjs';
import { tarFiles } from './archives.mjs';

export const ARTIFACTS = fileURLToPath(new URL('../../engine-artifacts', import.meta.url));
const TEXMF = join(ARTIFACTS, 'texmf');

/**
 * `[path, bytes]` of each file. `tiers` are the names of bundles for pdfLaTeX, such as
 * `core`. The list of the files has only these, as the library makes it.
 */
export function* treeFiles(tiers = []) {
  const paths = [];
  for (const [path, body] of filesOf(tiers)) {
    if (path === 'ls-R') continue;
    paths.push(path);
    yield [path, body];
  }
  yield ['ls-R', Buffer.from(lsR(paths))];
}

function* filesOf(tiers) {
  for (const tier of tiers) {
    const bundle = readFileSync(join(ARTIFACTS, `texmf-${tier}-pdflatex.tar.gz`));
    for (const [name, body] of tarFiles(gunzipSync(bundle))) {
      yield [name.replace(/^texmf\//, ''), body];
    }
  }
  if (tiers.length > 0) return;
  for (const entry of readdirSync(TEXMF, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const abs = join(entry.parentPath ?? entry.path, entry.name);
    yield [abs.slice(TEXMF.length + 1).replaceAll('\\', '/'), readFileSync(abs)];
  }
}
