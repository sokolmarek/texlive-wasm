#!/usr/bin/env node
// Writes ls-R, the list of files that kpathsea looks names up in.
//
//   node scripts/ls-r.mjs [tree]

import { readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The list for files by their path in the tree. */
export function lsR(paths) {
  const folders = new Map();
  const add = (folder, name) => {
    if (folders.has(folder)) return folders.get(folder).add(name);
    folders.set(folder, new Set([name]));
    if (folder) add(folder.replace(/(^|\/)[^/]*$/, ''), folder.replace(/^.*\//, ''));
  };
  for (const path of paths) {
    if (path !== 'ls-R') add(path.replace(/(^|\/)[^/]*$/, ''), path.replace(/^.*\//, ''));
  }
  return [
    '% ls-R -- filename database for kpathsea; do not change this line.\n',
    ...[...folders.keys()].sort().map((f) => `./${f}:\n${[...folders.get(f)].sort().join('\n')}\n`),
  ].join('\n');
}

export function writeLsR(tree) {
  const files = readdirSync(tree, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((e) => join(e.parentPath, e.name).slice(join(tree, '/').length).replaceAll('\\', '/'));
  writeFileSync(join(tree, 'ls-R'), lsR(files));
  return files.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tree =
    process.argv[2] ?? fileURLToPath(new URL('../engine-artifacts/texmf', import.meta.url));
  console.log(`ls-R: ${writeLsR(tree)} files`);
}
