#!/usr/bin/env node
// Writes ls-R, the list of files that kpathsea looks names up in.
//
//   node scripts/ls-r.mjs [tree]

import { readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function writeLsR(tree) {
  const lines = ['% ls-R -- filename database for kpathsea; do not change this line.'];
  (function list(folder) {
    const entries = readdirSync(join(tree, folder), { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isFile()) && !(folder === '' && e.name === 'ls-R'))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (entries.length > 0) lines.push('', `./${folder}:`, ...entries.map((e) => e.name));
    for (const e of entries) if (e.isDirectory()) list(folder ? `${folder}/${e.name}` : e.name);
  })('');
  writeFileSync(join(tree, 'ls-R'), `${lines.join('\n')}\n`);
  return lines.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tree =
    process.argv[2] ?? fileURLToPath(new URL('../engine-artifacts/texmf', import.meta.url));
  console.log(`ls-R: ${writeLsR(tree)} entries`);
}
