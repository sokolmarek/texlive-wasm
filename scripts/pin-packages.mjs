#!/usr/bin/env node
// Brings the pins in scripts/data/texlive-packages.json in line with the package
// database of the TeX Live release that the file names.
//
// To add a package, write its name into a group with the value null and run this.
// To move to another release, change `urls` and run it, then check that
// fetch-tds.sh collects the same release.

import { writeFileSync } from 'node:fs';

import { PINS_FILE, fromFirst, readPins, unxz } from './tds/archives.mjs';

const pins = readPins();
const packed = await fromFirst(pins.urls.map((url) => `${url}/tlpkg/texlive.tlpdb.xz`));
const known = new Map();
for (const about of unxz(packed).toString('utf8').split('\n\n')) {
  const field = (name) => new RegExp(`^${name} (.+)$`, 'm').exec(about)?.[1];
  known.set(field('name'), {
    size: Number(field('containersize')),
    sha512: field('containerchecksum'),
    licence: field('catalogue-license') ?? 'unknown',
  });
}
let changed = 0;
for (const group of Object.values(pins.groups)) {
  for (const [name, old] of Object.entries(group)) {
    const now = known.get(name);
    if (!now?.sha512) throw new Error(`The release has no package ${name}`);
    if (JSON.stringify(now) !== JSON.stringify(old)) changed++;
    group[name] = now;
  }
}
/** One line for each package, so that a change of one is a change of one line. */
const lines = (group) =>
  Object.keys(group)
    .sort()
    .map((name) => `      ${JSON.stringify(name)}: ${JSON.stringify(group[name])}`)
    .join(',\n');
const groups = Object.entries(pins.groups).map(
  ([name, group]) => `    "${name}": {\n${lines(group)}\n    }`,
);
writeFileSync(
  PINS_FILE,
  `{\n  "release": ${JSON.stringify(pins.release)},\n  "urls": ${JSON.stringify(pins.urls)},\n` +
    `  "groups": {\n${groups.join(',\n')}\n  }\n}\n`,
);
console.log(`${changed} pins changed`);
