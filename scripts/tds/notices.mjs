// What has to be told about licences: in the folder licenses/ of each TeX bundle,
// and beside each engine.
//
// No side effects, so the tests can import it.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TAKEN_IN_PART, WITHOUT_PATTERNS } from './languages.mjs';
import { licenceText, namesGnu, namesShareAlike } from './licences.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TEXTS = join(ROOT, 'scripts/data/licenses');
const REPOSITORY = 'https://github.com/sokolmarek/texlive-wasm';

/** The licence texts of a bundle: what is under each, and where the text is from. */
const BUNDLE_TEXTS = {
  'LPPL-1.3c.txt': ['most packages', 'https://www.latex-project.org/lppl/lppl-1-3c.txt'],
  'GPL-2.0.txt': ['see below', 'https://ftp.gnu.org/gnu/Licenses/gpl-2.0.txt'],
  'GPL-3.0.txt': ['see below', 'https://ftp.gnu.org/gnu/Licenses/gpl-3.0.txt'],
  'LGPL-2.1.txt': ['see below', 'https://ftp.gnu.org/gnu/Licenses/lgpl-2.1.txt'],
  'AGPL-3.0.txt': ['see below', 'https://ftp.gnu.org/gnu/Licenses/agpl-3.0.txt'],
  'OFL-1.1.txt': [
    'most added fonts, such as CM Unicode, Font Awesome, Libertine and STIX 2',
    'https://openfontlicense.org/documents/OFL.txt',
  ],
  'GUST-FONT-LICENSE.txt': [
    'Latin Modern and TeX Gyre',
    'https://www.gust.org.pl/projects/e-foundry/licenses/GUST-FONT-LICENSE.txt',
  ],
  'Apache-2.0.txt': [
    'Open Sans, Inconsolata and some classes',
    'https://www.apache.org/licenses/LICENSE-2.0.txt',
  ],
  'Bitstream-Vera.txt': ['Bera', 'https://mirrors.ctan.org/fonts/bera/LICENSE'],
  'XCharter-README.txt': [
    'Bitstream Charter and XCharter',
    'https://mirrors.ctan.org/fonts/xcharter/README',
  ],
  'Go-fonts.txt': [
    'the Go fonts',
    'https://raw.githubusercontent.com/golang/image/b7f8df6bc082334698d4505fb85fa05e99156b72/font/gofont/ttfs/README',
  ],
  'LICENSE.TL': ['TeX Live as a whole', 'https://tug.org/texlive/LICENSE.TL'],
};

/** What the short names of the TeX Catalogue stand for. */
const CATALOGUE = {
  lppl: 'LaTeX Project Public License (LPPL-1.3c.txt)',
  ofl: 'SIL Open Font License (OFL-1.1.txt)',
  gfl: 'GUST Font License (GUST-FONT-LICENSE.txt)',
  apache2: 'Apache License 2.0 (Apache-2.0.txt)',
  mit: 'MIT License',
  bsd: 'one of the BSD licenses',
  'cc-by': 'Creative Commons Attribution, https://creativecommons.org/licenses/by/4.0/',
  cc0: 'Creative Commons Zero',
  knuth: 'free, if a changed file gets another name',
  pd: 'public domain',
  'other-free': 'another free licence',
};

/** The files that every bundle has in licenses/. */
export const BUNDLE_FILES = ['NOTICE', 'PACKAGES.txt', ...Object.keys(BUNDLE_TEXTS)];

/** A licence text, or an error: nothing is packed without it. */
function readText(name, folder = TEXTS) {
  // This one is in the root of the repository, where pack-release.mjs has it from.
  const path = name === 'LICENSE.TL' ? join(ROOT, name) : join(folder, name);
  let text;
  try {
    text = readFileSync(path);
  } catch {
    throw new Error(`The licence text ${path} is missing`);
  }
  if (text.length === 0) throw new Error(`The licence text ${path} is empty`);
  return text;
}

/** Words in lines of 78 characters. */
function lines(words, indent = '') {
  const filled = [];
  let line = indent;
  for (const word of words) {
    if (line !== indent && line.length + word.length + 1 > 78) {
      filled.push(line);
      line = indent;
    }
    line += line === indent ? word : ` ${word}`;
  }
  return [...filled, line].join('\n');
}
const paragraph = (text) => lines(text.trim().split(/\s+/));
const listed = (names) =>
  [...names]
    .sort()
    .map((name) => `  ${name}`)
    .join('\n');

/** The archives that add-packages.mjs takes, with the licence and the address of each. */
function packageList({ release, urls, groups }) {
  const GPL = {
    'hyphen-czech': 'gpl2 or later',
    'hyphen-slovak': 'gpl2 or later',
    newpx: 'lppl gfl, and gpl for fonts that NOTICE names',
    newtx: 'lppl1.3, ofl, and gpl for fonts that NOTICE names',
  };
  const licenceOf = (name, { licence }) => {
    if (GPL[name]) return GPL[name];
    // The catalogue has none for these, or one that is not that of the patterns.
    return name.startsWith('hyphen-') ? 'as the header of each pattern file says' : licence;
  };
  return [
    paragraph(`Archives of ${release} that were added to the packages of Ubuntu, with the
      licence that the TeX Catalogue names for each. The files of a package have the last
      word. A bundle can hold a part of them only.`),
    Object.entries(CATALOGUE)
      .map(([name, meaning]) => `  ${name.padEnd(10)}  ${meaning}`)
      .join('\n'),
    ...Object.entries(groups).map(([group, pins]) =>
      [
        `${group.toUpperCase()}\n`,
        ...Object.entries(pins).map(
          ([name, pin]) => `${name}: ${licenceOf(name, pin)}\n  ${urls[0]}/archive/${name}.tar.xz`,
        ),
      ].join('\n'),
    ),
  ].join('\n\n');
}

/** What the files of a tree say about licences that ask for more than most others. */
function findings(files) {
  const kinds = ['gnuFonts', 'gnu3Fonts', 'gnu', 'shareAlike', 'unsold'];
  const found = Object.fromEntries(kinds.map((kind) => [kind, new Set()]));
  for (const [path, body] of files) {
    const text = licenceText(path, body);
    const isFont = path.startsWith('fonts/');
    const folder = path
      .split('/')
      .slice(0, isFont ? -1 : 3)
      .join('/');
    if (namesGnu(text)) {
      if (!/\.(pfb|otf|ttf)$/.test(path)) found.gnu.add(folder);
      else {
        found.gnuFonts.add(folder);
        if (/\bGNU\s*3(\.0)?\b/i.test(text)) found.gnu3Fonts.add(path);
      }
    }
    if (namesShareAlike(text)) found.shareAlike.add(folder);
    if (/be\s+distributed\s+in\s+exchange\s+for\s+money/.test(text)) found.unsold.add(path);
  }
  return found;
}

function bundleNotice(files, { release, urls }, version) {
  const { gnuFonts, gnu3Fonts, gnu, shareAlike, unsold } = findings(files);
  return [
    `The TeX tree of texlive-wasm ${version}\n${REPOSITORY}`,
    paragraph(`This is a selection of ${release} with changes, and comes without any warranty.
      Please send questions about it to the address above, and not to the people who make
      TeX Live. It is made from the packages texlive-* and lmodern of Ubuntu 24.04, and from
      the archives of ${release} in PACKAGES.txt.`),
    paragraph(`There is no single licence. Each package has its own, which its files state and
      https://ctan.org names. Every bundle has this same folder, also a bundle with only some
      of the files that are named here.`),

    'LICENCE TEXTS IN THIS FOLDER',
    Object.entries(BUNDLE_TEXTS)
      .map(([name, [about, source]]) => `  ${name}: ${about}\n    ${source}`)
      .join('\n'),

    'HYPHENATION PATTERNS UNDER THE GNU GPL',
    paragraph(`The Czech patterns are Copyright (C) 1995 Pavel Ševeček, the Slovak ones
      Copyright (C) 1992 Jana Chlebíková. Both are under the GNU General Public License,
      version 2 or later (GPL-2.0.txt), and are compiled into the formats pdflatex.fmt and
      xelatex.fmt. Their source is hyph-cs.tex and hyph-sk.tex in
      tex/generic/hyph-utf8/patterns/tex/, which are part of texmf.tar.gz and of two archives:`),
    [
      `${REPOSITORY}/releases/tag/${version}`,
      `${urls[0]}/archive/hyphen-czech.tar.xz`,
      `${urls[0]}/archive/hyphen-slovak.tar.xz`,
    ]
      .map((address) => `  ${address}`)
      .join('\n'),

    'FONTS UNDER THE GNU GPL',
    paragraph(`Fonts in these folders are under the GPL, as their headers say. txfonts and
      pxfonts are by Young Ryu, and Michael Sharpe made fonts of newtx and newpx from them. Of
      the added packages only these two have fonts with no other licence than the GPL.`),
    paragraph(`The headers of the URW fonts, FPL and Math Pazo allow that a PDF file contains
      the font, whatever the licence of the document is. Libertine, and what newtx has made
      from it, can be used under the OFL instead.`),
    listed(gnuFonts),
    paragraph(`These are made from GNU FreeFont, and their headers name version 3 of the GPL
      (GPL-3.0.txt). The headers of the others name no version, so any version applies to them.`),
    listed(gnu3Fonts),
    paragraph(`The last name of a folder is that of the package. The source is in its archive,
      and for some packages, such as fpl, mathpazo and newpx, in a second one:`),
    [`  ${urls[0]}/archive/<package>.tar.xz`, `  ${urls[0]}/archive/<package>.source.tar.xz`].join(
      '\n',
    ),

    'OTHER FILES THAT NAME A GNU LICENCE',
    paragraph(`In these folders are files under the GPL, the LGPL or the AGPL, or files that
      offer one of them next to another licence. The header of each file says which.`),
    lines([...gnu].sort(), '  '),

    'CREATIVE COMMONS ATTRIBUTION-SHAREALIKE',
    paragraph(`In these folders are files under this licence, or files that mention it. The
      header of each file says which.`),
    [3, 4].map((v) => `  https://creativecommons.org/licenses/by-sa/${v}.0/`).join('\n'),
    lines([...shareAlike].sort(), '  '),

    'FILES THAT MAY NOT BE SOLD',
    paragraph(`These may not be distributed in exchange for money, other than distribution
      costs. Take them out of anything that you sell.`),
    listed(unsold),

    'WHAT WAS CHANGED, AND WHAT WAS TAKEN IN PART',
    ...[
      `Documentation, sources and programs that need an operating system are left out. The
      unchanged packages are at https://packages.ubuntu.com/noble/tex/ and at the addresses in
      PACKAGES.txt.`,
      `Only a part was taken of ${TAKEN_IN_PART.join(', ')}.`,
      `The patterns of these languages were left out for their licence, or because there are
      none: ${WITHOUT_PATTERNS.join(', ')}. language.dat and language.dat.lua in
      tex/generic/config/ were made for this selection.`,
      `fonts/tfm/jknappen/ec/ and fonts/tfm/texlive-wasm/ have metrics of Latin Modern under
      the names and with the sizes of the EC and TC fonts (ec*.tfm, tc*.tfm), in place of the
      ones that these fonts have. The latter folder also has metrics that were made from the
      AFM files of CM Unicode (cmun*.tfm).`,
      `The font tables tex/latex/cbfonts-fd/lgr*.fd were cut down to one size, and
      tex/latex/texlive-wasm-fonts/ was made for this selection.`,
      `web2c/texmf.cnf has other paths, and fonts/map/pdftex/updmap/pdftex.map has lines for
      the added fonts.`,
    ].map(paragraph),
  ].join('\n\n');
}

/**
 * The folder licenses/ of a bundle, by path. `files` is the whole tree, not what the
 * bundle holds of it: whoever loads two bundles has one folder, from either of them.
 */
export function bundleLicences(files, pins, version, folder = TEXTS) {
  const contents = {
    NOTICE: Buffer.from(`${bundleNotice(files, pins, version)}\n`),
    'PACKAGES.txt': Buffer.from(`${packageList(pins)}\n`),
  };
  return new Map(
    BUNDLE_FILES.map((name) => [`licenses/${name}`, contents[name] ?? readText(name, folder)]),
  );
}

const GPL = 'is under the GNU General Public License (GPL-2.0.txt)';
const ENGINES = {
  pdflatex: {
    program: 'pdfTeX',
    folder: 'texk/web2c/pdftexdir',
    licence: `${GPL}, version 2 or later`,
    texts: ['GPL-2.0.txt'],
    changes: `pdfTeX was changed for this project in December 2026, so that a run can go on from
      a restore point: engine/patches/01-pdftex-restore-points.patch.`,
  },
  xelatex: {
    program: 'XeTeX',
    folder: 'texk/web2c/xetexdir',
    licence: 'has a licence of its own (XeTeX-COPYING.txt)',
    texts: ['XeTeX-COPYING.txt'],
  },
  lualatex: {
    program: 'LuaTeX',
    folder: 'texk/web2c/luatexdir',
    licence: `${GPL}, version 2 or later`,
    texts: ['GPL-2.0.txt'],
  },
  bibtexu: { program: 'BibTeXu', folder: 'texk/bibtex-x', licence: GPL, texts: ['GPL-2.0.txt'] },
  xdvipdfmx: {
    program: 'xdvipdfmx',
    folder: 'texk/dvipdfm-x',
    licence: `${GPL}, version 2 or later`,
    texts: ['GPL-2.0.txt'],
  },
  makeindex: {
    program: 'MakeIndex',
    folder: 'texk/makeindexk',
    licence: 'has a licence of its own (MakeIndex-COPYING.txt)',
    texts: ['MakeIndex-COPYING.txt'],
  },
};

/** The files that pack-release.mjs writes beside an engine. */
export const ENGINE_FILES = [
  'NOTICE',
  'LICENSE.TL',
  'LGPL-2.1.txt',
  ...new Set(Object.values(ENGINES).flatMap(({ texts }) => texts)),
];

function texliveNotice(engine, { version, commit, license }) {
  const { program, folder, licence, changes = '' } = ENGINES[engine];
  return [
    `${program}, compiled to WebAssembly for texlive-wasm ${version}`,
    paragraph(`${program} is a part of TeX Live and ${licence}. It is linked with kpathsea, which
      is under the GNU Lesser General Public License, version 2.1 or later (LGPL-2.1.txt), and
      with other libraries of TeX Live, whose licences are beside their source.
      ${license ? 'LICENSE.TL has the general conditions of TeX Live.' : ''}`),
    paragraph(`This is not the original program. ${changes} The changes for the build are in the
      folder engine/ of texlive-wasm, which itself is under the MIT License. There is no
      warranty.`),
    [
      'The complete source:',
      `  texlive-wasm ${version}, with the build scripts in engine/`,
      `    ${REPOSITORY}/tree/${version}`,
      `  TeX Live, with ${program} in ${folder}/ and the libraries in libs/ and texk/`,
      `    https://github.com/TeX-Live/texlive-source/tree/${commit}`,
    ].join('\n'),
  ];
}

function biberNotice({ version, license }) {
  const script = readFileSync(join(ROOT, 'engine/scripts/biber/spike-build.sh'), 'utf8');
  const [perl, biber] = ['PERL', 'BIBER'].map(
    (name) => new RegExp(`^${name}_VERSION=(\\S+)$`, 'm').exec(script)[1],
  );
  return [
    `Biber, compiled to WebAssembly for texlive-wasm ${version}`,
    paragraph(`Biber ${biber} is by Philip Kime and François Charette and under the Artistic
      License 2.0. It runs in Perl ${perl}, which is under the GNU General Public License or the
      Artistic License. The Perl modules in biber-vfs.tar.gz and the libraries in biber.wasm have
      their own licences, which their source states.
      ${license ? 'LICENSE.TL has the general conditions of TeX Live, which has Biber, too.' : ''}`),
    paragraph(`These are not the original programs: engine/scripts/biber/ in texlive-wasm has the
      changes for the build. texlive-wasm itself is under the MIT License. There is no
      warranty.`),
    [
      'The complete source:',
      `  texlive-wasm ${version}: spike-build.sh in engine/scripts/biber/ names the archives of all`,
      '  programs and libraries, and cpan-lock.txt beside it those of the other Perl modules',
      `    ${REPOSITORY}/tree/${version}/engine/scripts/biber`,
      `  Biber: https://github.com/plk/biber/tree/v${biber}`,
      `  Perl: https://www.cpan.org/src/5.0/perl-${perl}.tar.gz`,
      '  The Artistic License 2.0: https://www.perlfoundation.org/artistic-license-20.html',
    ].join('\n'),
  ];
}

/**
 * The files about licences beside an engine, by name. `commit` is that of
 * vendor/texlive-source, and `license` is LICENSE.TL, or null in a local archive.
 */
export function engineLicences(engine, about) {
  const isBiber = engine === 'biber';
  const texts = isBiber ? [] : [...ENGINES[engine].texts, 'LGPL-2.1.txt'];
  const notice = (isBiber ? biberNotice(about) : texliveNotice(engine, about)).join('\n\n');
  return new Map([
    ['NOTICE', Buffer.from(`${notice}\n`)],
    ...(about.license ? [['LICENSE.TL', about.license]] : []),
    ...texts.map((name) => [name, readText(name)]),
  ]);
}
