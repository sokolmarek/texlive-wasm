#!/usr/bin/env node
/**
 * add-packages.mjs — add languages, packages and fonts to engine-artifacts/texmf/.
 *
 * Run it after fetch-tds.sh and before the formats are built, because only a
 * format can hold hyphenation patterns. fetch-tds.sh collects the packages of
 * Ubuntu, which have neither patterns nor the classes of publishers. What is
 * added here comes from the frozen archives of the same TeX Live, each compared
 * with the digest in scripts/data/texlive-packages.json.
 *
 *   node scripts/add-packages.mjs             everything
 *   node scripts/add-packages.mjs patterns languages packages   without the fonts, 60 MB
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeLsR } from './ls-r.mjs';
import { openGroup, readPins } from './tds/archives.mjs';
import { FONT_MAP, mergeFontMap, standIns } from './tds/fonts.mjs';
import {
  filesOf,
  languageDat,
  languageDatLua,
  languageFiles,
  patternFiles,
} from './tds/languages.mjs';
import { underCopyleft } from './tds/licences.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TREE = join(ROOT, 'engine-artifacts/texmf');
const CACHE = join(ROOT, 'engine/.cache/texlive');
/** Read by pack-tds.mjs --tier languages. */
const LANGUAGE_FILES = join(ROOT, 'engine-artifacts/texmf-languages.list');

if (!existsSync(join(TREE, FONT_MAP))) {
  console.error('Run scripts/fetch-tds.sh first to populate', TREE);
  process.exit(1);
}

const pins = readPins();
const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in pins.groups));
if (unknown.length > 0) {
  console.error(`Unknown group: ${unknown.join(', ')} (${Object.keys(pins.groups).join('|')})`);
  process.exit(1);
}
const groups = {};
for (const [name, group] of Object.entries(pins.groups)) {
  if (asked.length > 0 && !asked.includes(name)) continue;
  const size = Object.values(group).reduce((sum, pin) => sum + pin.size, 0);
  console.log(`${name}: ${Object.keys(group).length} archives (${(size / 1e6).toFixed(1)} MB)`);
  groups[name] = await openGroup(group, pins, CACHE);
}

const nothing = { files: new Map(), mapLines: [] };
const languages = groups.languages ? languageFiles(groups.languages) : nothing;
const rest = [filesOf(groups.packages ?? {}), filesOf(groups.fonts ?? {})];

const inTree = {
  get(path) {
    try {
      return readFileSync(join(TREE, path));
    } catch {
      return undefined;
    }
  },
};
const metrics = new Map();
for (const entry of readdirSync(join(TREE, 'fonts/tfm'), { recursive: true })) {
  const path = `fonts/tfm/${String(entry).replaceAll('\\', '/')}`;
  if (path.endsWith('.tfm')) metrics.set(basename(path, '.tfm'), path);
}
const t1 = standIns(inTree, (font) => metrics.get(font));

const added = new Map();
for (const { files } of [languages, ...rest, t1]) {
  for (const [path, body] of files) added.set(path, body);
}
if (groups.patterns) {
  // Two of these are under the GPL by the decision that languages.mjs explains.
  for (const [path, body] of patternFiles(groups.patterns)) added.set(path, body);
  for (const [name, list] of [
    ['language.dat', languageDat(groups.patterns)],
    ['language.dat.lua', languageDatLua(groups.patterns)],
  ]) {
    added.set(`tex/generic/config/${name}`, Buffer.from(list, 'latin1'));
  }
}
const refused = underCopyleft(added);
if (refused.length > 0) {
  console.error(`These files are under a copyleft licence:\n  ${refused.join('\n  ')}`);
  process.exit(1);
}

const mapLines = [t1, languages, ...rest].flatMap((from) => from.mapLines);
added.set(FONT_MAP, mergeFontMap(inTree.get(FONT_MAP), mapLines));

// Tables of the Greek fonts for all of their sizes, which fetch-tds.sh leaves out.
if (groups.languages) rmSync(join(TREE, 'tex/latex/cbfonts-fd'), { recursive: true, force: true });
let bytes = 0;
for (const [path, body] of added) {
  mkdirSync(dirname(join(TREE, path)), { recursive: true });
  writeFileSync(join(TREE, path), body);
  bytes += body.length;
}
// The format of Ubuntu for output in DVI. No engine here can load it.
rmSync(join(TREE, 'web2c/pdftex/latex.fmt'), { force: true });
// The core bundle has the metrics of the T1 fonts.
writeFileSync(LANGUAGE_FILES, `${[...languages.files.keys()].sort().join('\n')}\n`);
console.log(`Added ${added.size} files (${(bytes / 1e6).toFixed(1)} MB)`);
console.log(`ls-R: ${writeLsR(TREE)} files`);
