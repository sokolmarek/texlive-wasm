#!/usr/bin/env node
/**
 * pack-tds.mjs — pack engine-artifacts/texmf/ into compressed tarballs for
 * runtime download + decompression.
 *
 * Full bundle (default):
 *   engine-artifacts/texmf.tar.gz   gzip-9 (size tracks the fetch-tds.sh package set)
 *   engine-artifacts/texmf.tar.br   brotli-11 (~18 MB; Chrome 121+/FF 127+)
 *
 * Core bundle (`--tier core --engine <id>`): the subset a mobile app
 * preloads at engine init — patterns from scripts/data/core-tier.list plus
 * scripts/data/core-tier.<engine>.list (the engine's .fmt and friends):
 *   engine-artifacts/texmf-core-<engine>.tar.gz / .tar.br
 * The long tail is then served on-miss by lazy backends (TauriFS/OPFS/CDN).
 * ls-R is intentionally excluded: the worker regenerates an exact db from
 * whatever is actually loaded (see src/core/lsr.ts).
 *
 * One engine (`--tier full --engine pdflatex`): the whole tree without what only
 * the other engines read, from scripts/data/engine-tier.<engine>.list:
 *   engine-artifacts/texmf-<engine>.tar.gz / .tar.br
 *
 * Languages (`--tier languages --engine <id>`): what scripts/add-packages.mjs
 * added for languages other than English, to load next to a core bundle:
 *   engine-artifacts/texmf-languages-<engine>.tar.gz / .tar.br
 *
 * Every bundle also has texmf/licenses/ (scripts/tds/notices.mjs), whatever its tier.
 * No bundle has the programs of the tree that need a computer (scripts/tds/programs.mjs),
 * and none is made with a font whose metric does not fit its outlines (scripts/tds/widths.mjs).
 *
 * The tar is written by a minimal pure-JS USTAR writer (sorted entries,
 * zeroed mtime/uid/gid) so the bytes are reproducible and the script runs
 * identically on Linux, macOS and Windows — no GNU tar required.
 *
 * Usage:
 *   node scripts/pack-tds.mjs
 *   node scripts/pack-tds.mjs --tier core --engine pdflatex
 *   node scripts/pack-tds.mjs --tier full --engine pdflatex
 *   node scripts/pack-tds.mjs --tier languages --engine pdflatex
 *
 * `--artifacts <dir>` stands for another folder than engine-artifacts/.
 */
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, statSync, readdirSync, existsSync } from 'node:fs';
import { gzipSync, brotliCompressSync, constants as zlibC } from 'node:zlib';
import { join, relative, resolve } from 'node:path';

import { lsR } from './ls-r.mjs';
import { readPins } from './tds/archives.mjs';
import { FONT_MAP } from './tds/fonts.mjs';
import { bundleLicences } from './tds/notices.mjs';
import { isProgram } from './tds/programs.mjs';
import { shortList, wrongWidths } from './tds/widths.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

const args = process.argv.slice(2);
const argOf = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : undefined;
};
const ARTIFACTS = resolve(argOf('--artifacts') ?? join(REPO_ROOT, 'engine-artifacts'));
const TEXMF = join(ARTIFACTS, 'texmf');
const tier = argOf('--tier') ?? 'full';
const engine = argOf('--engine');
// Brotli-11 on a multi-hundred-MB tar costs many minutes. The release only
// publishes the gzip (WebKit has no DecompressionStream('br')), so the release
// path passes --no-brotli and does not pay for an archive nobody ships.
const noBrotli = args.includes('--no-brotli');
if (!['full', 'core', 'languages'].includes(tier)) {
  console.error(`pack-tds: unknown --tier ${tier} (full|core|languages)`);
  process.exit(1);
}
if (tier !== 'full' && !engine) {
  console.error(`pack-tds: --tier ${tier} requires --engine <id>`);
  process.exit(1);
}

const stem = ['texmf', ...(tier === 'full' ? [] : [tier]), ...(engine ? [engine] : [])].join('-');
const TAR_GZ = join(ARTIFACTS, `${stem}.tar.gz`);
const TAR_BR = join(ARTIFACTS, `${stem}.tar.br`);

try {
  statSync(TEXMF);
} catch {
  console.error(`texmf not found at ${TEXMF}. Run scripts/fetch-tds.sh first.`);
  process.exit(1);
}

// Ubuntu's packages have one that is under the AGPL and nothing else. An app with it
// would have to offer its own source, and nobody needs it: it prints a picture.
const LEFT_OUT = 'tex/latex/hereapplies/';

const matcher = loadMatcher();

console.error(`[pack-tds] creating ${stem} tar archive (reproducible, pure JS)...`);
const tree = new Map();
(function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full);
    else if (st.isFile()) {
      const tds = relative(TEXMF, full).replaceAll('\\', '/');
      const body = readFileSync(full);
      // Both are made anew; a tree from an unpacked bundle has old ones.
      if (tds === 'ls-R' || tds.startsWith('licenses/')) continue;
      if (tds.startsWith(LEFT_OUT)) continue;
      if (!isProgram(tds, body)) tree.set(tds, body);
    }
  }
})(TEXMF);

const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const files = new Map([
  ...bundleLicences(tree, readPins(), `v${version}`),
  ...[...tree].filter(([tds]) => !matcher || matcher(tds)),
]);
// The font map of the languages is in the core bundle, which they are loaded next to.
if (tree.has(FONT_MAP)) {
  const { compared, wrong } = wrongWidths(new Map([[FONT_MAP, tree.get(FONT_MAP)], ...files]));
  if (wrong.length > 0) {
    console.error(`pack-tds: ${stem} would have wrong metrics (${wrong.length}):${shortList(wrong)}`);
    process.exit(1);
  }
  console.error(`[pack-tds] ${compared} fonts have the metrics of their outlines`);
}
// Of a part of the tree the worker makes its own list.
if (!matcher) files.set('ls-R', Buffer.from(lsR(files.keys())));

const chunks = [];
for (const [tds, data] of files) {
  chunks.push(ustarHeader(`texmf/${tds}`, data.length), data);
  const pad = (512 - (data.length % 512)) % 512;
  if (pad) chunks.push(Buffer.alloc(pad));
}
chunks.push(Buffer.alloc(1024)); // two empty 512-byte end blocks
const tar = Buffer.concat(chunks);
console.error(
  `[pack-tds] tar: ${(tar.length / 1024 / 1024).toFixed(1)} MB (${files.size} files, ${tree.size} in the tree)`,
);

// The library unpacks no more than this (MAX_DECOMPRESSED_BYTES in src/vfs/tar.ts).
if (tar.length > 512 * 1024 * 1024) {
  console.error(`pack-tds: no engine could load ${stem}: it unpacks to more than 512 MB`);
  process.exit(1);
}

console.error('[pack-tds] gzip-9...');
const gz = gzipSync(tar, { level: 9 });
writeFileSync(TAR_GZ, gz);
console.error(`[pack-tds]   → ${TAR_GZ}: ${(gz.length / 1024 / 1024).toFixed(1)} MB`);

if (noBrotli) {
  console.error('[pack-tds] brotli skipped (--no-brotli)');
} else {
  console.error('[pack-tds] brotli-11 (slow)...');
  const br = brotliCompressSync(tar, {
    params: {
      [zlibC.BROTLI_PARAM_QUALITY]: 11,
      [zlibC.BROTLI_PARAM_LGWIN]: 24,
    },
  });
  writeFileSync(TAR_BR, br);
  console.error(`[pack-tds]   → ${TAR_BR}: ${(br.length / 1024 / 1024).toFixed(1)} MB`);
}

console.error('[pack-tds] done');

/** Which paths of the tree go into the bundle, or null for all of them. */
function loadMatcher() {
  if (tier === 'full') return engine ? matcherOf([`engine-tier.${engine}.list`]) : null;
  if (tier === 'core') return matcherOf(['core-tier.list', `core-tier.${engine}.list`]);
  const added = new Set(readFileSync(join(ARTIFACTS, 'texmf-languages.list'), 'utf8').split('\n'));
  const readable = matcherOf([`engine-tier.${engine}.list`]);
  return (tdsPath) => added.has(tdsPath) && readable(tdsPath);
}

/** Compiles lists of scripts/data/ into a path predicate. */
function matcherOf(names) {
  const wanted = [];
  const unwanted = [];
  for (const name of names) {
    const list = join(REPO_ROOT, 'scripts/data', name);
    if (!existsSync(list)) continue;
    for (const raw of readFileSync(list, 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('!')) unwanted.push(globToRegex(line.slice(1)));
      else wanted.push(globToRegex(line));
    }
  }
  if (wanted.length === 0) {
    console.error(`pack-tds: no patterns found in ${names.join(', ')}`);
    process.exit(1);
  }
  return (tdsPath) =>
    wanted.some((re) => re.test(tdsPath)) && !unwanted.some((re) => re.test(tdsPath));
}

function globToRegex(glob) {
  // Supported: `**` (any depth), `*` (single segment), literal otherwise.
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('**', '\0')
    .replaceAll('*', '[^/]*')
    .replaceAll('\0', '.*');
  return new RegExp(`^${escaped}$`);
}

function ustarHeader(path, size) {
  const buf = Buffer.alloc(512);
  const { prefix, name } = splitUstarPath(path);
  buf.write(name, 0, 100);
  writeOctal(buf, 100, 8, 0o644); // mode
  writeOctal(buf, 108, 8, 0); // uid
  writeOctal(buf, 116, 8, 0); // gid
  writeOctal(buf, 124, 12, size); // size
  writeOctal(buf, 136, 12, 0); // mtime — zero for reproducible bytes
  buf.fill(0x20, 148, 156); // checksum placeholder (spaces)
  buf[156] = 0x30; // typeflag '0' regular file
  buf.write('ustar\0', 257, 6); // magic
  buf.write('00', 263, 2); // version
  if (prefix) buf.write(prefix, 345, 155);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  writeOctal(buf, 148, 7, sum);
  buf[155] = 0x20;
  return buf;
}

function splitUstarPath(path) {
  if (Buffer.byteLength(path) <= 100) return { prefix: '', name: path };
  // Split on the last '/' that leaves name ≤ 100 and prefix ≤ 155.
  for (let i = path.length - 1; i >= 0; i--) {
    if (path[i] !== '/') continue;
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(name) <= 100 && Buffer.byteLength(prefix) <= 155) {
      return { prefix, name };
    }
  }
  throw new Error(`pack-tds: path too long for USTAR (${path})`);
}

function writeOctal(buf, offset, len, value) {
  const str = value.toString(8).padStart(len - 1, '0');
  buf.write(str + '\0', offset, len);
}
