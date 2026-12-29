#!/usr/bin/env node
/**
 * strip-biber-vfs.mjs: a copy of biber-vfs.tar.gz without programs for a computer.
 *
 * The Perl modules come with shared libraries that were made for the machine that
 * built them. Biber has its own in the engine.
 *
 *   node scripts/strip-biber-vfs.mjs <biber-vfs.tar.gz> <copy>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

import { tarWithout } from './tds/archives.mjs';
import { isNative } from './tds/programs.mjs';

const [from, to] = process.argv.slice(2);
if (!from || !to) {
  console.error('Usage: node scripts/strip-biber-vfs.mjs <biber-vfs.tar.gz> <copy>');
  process.exit(1);
}
const unwanted = [];
const tar = tarWithout(gunzipSync(readFileSync(from)), (name) => {
  if (isNative(name)) unwanted.push(name);
  return isNative(name);
});
writeFileSync(to, gzipSync(tar, { level: 9 }));
console.log(`${to}: without ${unwanted.join(', ') || 'anything'}`);
