// What LaTeX needs for other languages than English, made from the archives of
// TeX Live: the list of hyphenation patterns, and Cyrillic, Greek and Vietnamese
// fonts of a size that a browser and a tablet can load.
//
// No side effects, so the tests can import it.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { actions } from './archives.mjs';
import { fontLines } from './fonts.mjs';
import { makeTfm, readAfm, readEncoding } from './tfm.mjs';

/** Date of the font tables below, as LaTeX prints it into its log. */
const MADE = '2026/12/28';

/**
 * Languages without patterns here, so TeX does not break their words. TeX Live
 * 2023 has none for albanian, azerbaijani, breton, japanese, lsorbian, malay and
 * northernsami. Those of ibycus, mongolianlmc and romanian state no licence. The
 * others are under a copyleft licence, or their archive has such patterns.
 *
 * They need the empty patterns of TeX Live, because for a language that is not in
 * the format babel takes the American ones, which break its words wrongly.
 */
export const WITHOUT_PATTERNS = [
  'albanian',
  'armenian',
  'azerbaijani',
  'breton',
  'hungarian',
  'ibycus',
  'indonesian',
  'japanese',
  'latvian',
  'lsorbian',
  'macedonian',
  'malay',
  'mongolianlmc',
  'northernsami',
  'romanian',
  'serbianc',
];
/** Languages that break their words like another one, which TeX Live leaves out. */
const ALIKE = { serbian: ['bosnian'] };
const EMPTY_PATTERNS = 'zerohyph.tex';

/** The list of languages that goes into the format, in the form of babel. */
export function languageDat(archives) {
  let dat = archives['hyphen-base'].get('tex/generic/config/language.us').toString('latin1');
  dat = `${dat.trimEnd()}\n`;
  for (const name of Object.keys(archives).sort()) {
    for (const action of actions(archives[name], 'AddHyphen')) {
      const {
        name: language,
        file,
        synonyms = '',
        databases = 'dat',
      } = Object.fromEntries([...action.matchAll(/(\w+)=(\S*)/g)].map((m) => [m[1], m[2]]));
      if (!databases.split(',').includes('dat') || WITHOUT_PATTERNS.includes(language)) continue;
      dat += `${language} ${file}\n`;
      const others = [...synonyms.split(',').filter(Boolean), ...(ALIKE[language] ?? [])];
      for (const synonym of others) dat += `=${synonym}\n`;
    }
  }
  return dat + WITHOUT_PATTERNS.map((language) => `${language} ${EMPTY_PATTERNS}\n`).join('');
}

/**
 * The same list for LuaTeX, which loads the patterns of a language when a document
 * asks for it, in place of having them in the format.
 */
export function languageDatLua(archives) {
  const own = archives['hyphen-base'].get('tex/generic/config/language.us.lua').toString('latin1');
  const list = (names) =>
    names
      .filter(Boolean)
      .map((name) => `"${name}"`)
      .join(',');
  let lua = `${own.trimEnd()}\n`;
  for (const name of Object.keys(archives).sort()) {
    for (const action of actions(archives[name], 'AddHyphen')) {
      const about = Object.fromEntries(
        [...action.matchAll(/(\w+)=("[^"]*"|\S*)/g)].map((m) => [m[1], m[2]]),
      );
      const { name: language, synonyms = '', databases = 'dat,def,lua' } = about;
      if (!databases.split(',').includes('lua') || WITHOUT_PATTERNS.includes(language)) continue;
      const others = [...synonyms.split(','), ...(ALIKE[language] ?? [])];
      lua +=
        `\t["${language}"]={\n\t\tloader="${about.file}",\n` +
        `\t\tlefthyphenmin=${about.lefthyphenmin || 2},\n` +
        `\t\trighthyphenmin=${about.righthyphenmin || 3},\n` +
        `\t\tsynonyms={${list(others)}},\n` +
        (about.luaspecial
          ? `\t\tspecial="${about.luaspecial.replaceAll('"', '')}",\n`
          : `\t\tpatterns="${about.file_patterns ?? ''}",\n` +
            `\t\thyphenation="${about.file_exceptions ?? ''}",\n`) +
        '\t},\n';
    }
  }
  return `${lua}}\n`;
}

const PERMISSIVE = /^(BSD|LPPL|MIT)\b/;
/** Under the GNU GPL. The maintainer decided to ship these two, and no others. */
const GPL_PATTERNS = ['hyph-cs.tex', 'hyph-sk.tex'];
/** Pattern files without a header that lists licences. Their own words, or those
 *  of the package they are part of, let anybody pass them on. */
const TERMS_IN_WORDS = [
  'cyryoal.tex',
  'dehyphn-x-2023-03-06.tex',
  'dehyphn.tex',
  'dehypht-x-2023-03-06.tex',
  'dehypht.tex',
  'dumyhyph.tex',
  'hyph-bg.tex',
  'hyph-en-us.tex',
  'hyph-eu.tex',
  'hyph-fi.tex',
  'hyph-nb.tex',
  'hyph-nn.tex',
  'hyph-no.tex',
  'hyph-sa.tex',
  'hyphen.tex',
  'hypht2.tex',
  'ruhyphal.tex',
  'ruhyphen.tex',
  'ukrhyph.tex',
  'ukrhypmp.tex',
  'zerohyph.tex',
];
/** Packages under the LPPL as a whole. */
const FREE_PACKAGES = /^tex\/generic\/(ruhyphen|ukrhyph)\//;

/**
 * The pattern files among `read` that must not be in the format, because no
 * licence that they offer is a permissive one. `files` is all that TeX had: a file
 * for engines with 8 bits often leaves the licence to the one it stands for.
 */
export function refusedPatterns(files, read) {
  const allowed = new Set([...GPL_PATTERNS, ...TERMS_IN_WORDS]);
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
  for (const [path, body] of files) {
    if (!/\/hyph-[^/]+\.tex$|\.pat$/.test(path)) continue;
    const text = body.toString('latin1');
    const block = /^% licen[cs]e:.*\n((?:%(?: {2,}.*| *)\n)*)/m.exec(text)?.[1] ?? '';
    if (![...block.matchAll(/name: *(.+)/g)].some(([, name]) => PERMISSIVE.test(name))) continue;
    allowed.add(nameOf(path));
    for (const [, older] of text.matchAll(/^% +legacy_patterns: (\S+)/gm)) allowed.add(older);
  }
  return read
    .filter((path) => path.startsWith('tex/generic/') && !FREE_PACKAGES.test(path))
    .filter((path) => /\\patterns\s*\{/.test(files.get(path)?.toString('latin1') ?? ''))
    .filter((path) => {
      const source = /auto-generated from (\S+\.tex)/.exec(files.get(path).toString('latin1'));
      // Those with a quotation mark in them belong to the other patterns of the language.
      return !allowed.has(source?.[1] ?? nameOf(path).replace(/^hyph-quote-/, 'hyph-'));
    });
}

/** The files that the log of a TeX run says were read, by their path in the tree. */
export const filesRead = (log) => [
  ...new Set(Array.from(log.matchAll(/\(\/texmf-dist\/([^\s()]+)/g), ([, path]) => path)),
];

/** Font tables of these packages point at hundreds of files, so ours replace them. */
const isFontTable = (path) => path.endsWith('.fd');
const CYRILLIC_ENCODING =
  /(t2.enc|x2enc|ot2enc|lcyenc|lcydefs|lcy|cp1251|koi8-[ru]+|iso88595|cp866|maccyr|macukr|mik)\.(def|sty)$/;

/** The parts of an archive that are taken, where that is not all of it. */
const ONLY = {
  cyrillic: (path) => !isFontTable(path) && CYRILLIC_ENCODING.test(path),
  // The file for varioref is under the GNU LGPL. No document needs it.
  vntex: (path) =>
    path.startsWith('tex/latex/') && !isFontTable(path) && !path.endsWith('/varioref-vi.sty'),
  // Made into fonts below.
  'cm-unicode': () => false,
  cbfonts: () => false,
  'cbfonts-fd': () => false,
};

/** Whether anything in the tree reads a file of an archive. */
const isUseful = (path) =>
  /^(tex|bibtex|makeindex|fonts\/(tfm|vf|type1|enc|map|cmap|opentype|truetype))\//.test(path);

/** The patterns in the tree at `root` that TeX read for a format and that must not
 *  be in it. `log` is the one that it wrote meanwhile. */
export function refusedInFormat(root, log) {
  const files = new Map();
  for (const folder of ['hyphen', 'hyph-utf8', 'dehyph-exptl']) {
    if (!existsSync(join(root, 'tex/generic', folder))) continue;
    for (const name of readdirSync(join(root, 'tex/generic', folder), { recursive: true })) {
      const path = `tex/generic/${folder}/${name.replaceAll('\\', '/')}`;
      if (path.endsWith('.tex')) files.set(path, readFileSync(join(root, path)));
    }
  }
  return refusedPatterns(files, filesRead(log));
}

/** The archives of the patterns without those whose licence does not allow them. */
export function patternFiles(archives) {
  const { files } = filesOf(archives);
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
  // The plain text versions for LuaTeX say nothing about a licence.
  const refused = new Set(
    refusedPatterns(files, [...files.keys()]).map((path) => nameOf(path).replace(/\.tex$/, '')),
  );
  for (const path of files.keys()) {
    if (refused.has(nameOf(path).replace(/(\.(pat|hyp|chr|lic))?\.(tex|txt)$/, '')))
      files.delete(path);
  }
  return files;
}

/** The files of some archives, and the font map lines that they need. */
export function filesOf(archives) {
  const files = new Map();
  const mapLines = [];
  for (const [name, archive] of Object.entries(archives)) {
    const wanted = ONLY[name] ?? (() => true);
    for (const [path, body] of archive) if (isUseful(path) && wanted(path)) files.set(path, body);
    for (const map of actions(archive, 'addM')) {
      const [path, body] = [...archive].find(([p]) => p.endsWith(`/${map.trim()}`)) ?? [];
      if (files.has(path)) mapLines.push(...fontLines(body).values());
    }
  }
  return { files, mapLines };
}

/** The same for the languages, with fonts for Cyrillic, Vietnamese and Greek. */
export function languageFiles(archives) {
  const { files, mapLines } = filesOf(archives);
  cmUnicode(archives['cm-unicode'], files, mapLines);
  cbGreek(archives['cbfonts-fd'], archives.cbfonts, files, mapLines);
  return { files, mapLines };
}

/** Offers the LPPL as well. */
const GNU_AMONG_OTHERS = ['magyar.ldf'];

/** The files that name a GNU licence, which nobody has agreed to pass on. */
export const underGnuLicence = (files) =>
  [...files.keys()].filter(
    (path) =>
      // Fonts and pictures can contain any three letters.
      /^(tex|bibtex|makeindex)\//.test(path) &&
      !/\.(pdf|eps|png|jpe?g)$/.test(path) &&
      !GNU_AMONG_OTHERS.some((name) => path.endsWith(`/${name}`)) &&
      /\bGNU\s+((lesser|library|affero)\s+)?general\s+public\s+licen[sc]e|\b[LA]?GPL\b/i.test(
        files.get(path).toString('latin1').replace(/%+/g, ''),
      ),
  );

// One size of CM Unicode for every style: series, shape, and the font file.
const CYRILLIC_STYLES = {
  cmr: [
    ['m', 'n', 'cmunrm'],
    ['m', 'sl', 'cmunsl'],
    ['m', 'it', 'cmunti'],
    ['m', 'sc', 'cmunrm'],
    ['bx', 'n', 'cmunbx'],
    ['bx', 'sl', 'cmunbl'],
    ['bx', 'it', 'cmunbi'],
    ['bx', 'sc', 'cmunbx'],
  ],
  cmss: [
    ['m', 'n', 'cmunss'],
    ['m', 'sl', 'cmunsi'],
    ['m', 'it', 'cmunsi'],
    ['bx', 'n', 'cmunsx'],
    ['bx', 'sl', 'cmunso'],
    ['bx', 'it', 'cmunso'],
  ],
  cmtt: [
    ['m', 'n', 'cmuntt'],
    ['m', 'sl', 'cmunst'],
    ['m', 'it', 'cmunit'],
    ['bx', 'n', 'cmuntb'],
    ['bx', 'it', 'cmuntx'],
  ],
};
/** The encodings, with the dvips encoding files for text and small capitals. */
const CM_UNICODE_ENCODINGS = { T2A: { text: 'la', smallCaps: 'lasc' }, T5: { text: 'vn' } };
const LATIN_MODERN = { cmr: 'lmr', cmss: 'lmss', cmtt: 'lmtt' };
const SHAPES = ['n', 'sl', 'it', 'sc'];

/** A font definition file. `fonts` are `[series, shape, font]`. */
function fontTable(encoding, family, about, fonts, setting = '') {
  const lines = [
    `\\ProvidesFile{${encoding.toLowerCase()}${family}.fd}[${MADE} ${about}]`,
    `\\DeclareFontFamily{${encoding}}{${family}}{${setting}}`,
    ...fonts.map(
      ([series, shape, font]) =>
        `\\DeclareFontShape{${encoding}}{${family}}{${series}}{${shape}}{<->${font}}{}`,
    ),
  ];
  return Buffer.from(`${lines.join('\n')}\n`);
}

/** The table for Latin Modern in an encoding whose letters it does not have. Without
 *  one LaTeX forgets bold and italic, too. */
const nextToLatinModern = (encoding, family) =>
  fontTable(
    encoding,
    LATIN_MODERN[family],
    `${encoding} next to Latin Modern`,
    ['m', 'b', 'bx'].flatMap((series) =>
      SHAPES.map((shape) => [series, shape, `ssub*${family}/${series}/${shape}`]),
    ),
  );

/** Words in a typewriter font are not broken. */
const settingOf = (family) => (family === 'cmtt' ? '\\hyphenchar\\font=-1' : '');

/** Cyrillic and Vietnamese: CM Unicode, with metrics made from its AFM files. */
function cmUnicode(archive, files, mapLines) {
  const read = (folder, name) => archive.get(`fonts/${folder}/cm-unicode/${name}`);
  const afm = (font) => read('afm/public', `${font}.afm`).toString('latin1');
  for (const [encoding, codes] of Object.entries(CM_UNICODE_ENCODINGS)) {
    const lower = encoding.toLowerCase();
    for (const [family, styles] of Object.entries(CYRILLIC_STYLES)) {
      const fonts = styles.map(([series, shape, file]) => {
        if (shape === 'sc' && !codes.smallCaps) {
          return [series, shape, `ssub*${family}/${series}/n`];
        }
        const code = shape === 'sc' ? codes.smallCaps : codes.text;
        const font = `${file}-${lower}${shape === 'sc' ? 'sc' : ''}`;
        const metrics = `fonts/tfm/texlive-wasm/${font}.tfm`;
        if (!files.has(metrics)) {
          const table = read('enc/dvips', `cmu-${code}.enc`);
          const options = { scheme: `TeX ${encoding}`, mono: family === 'cmtt' };
          files.set(
            metrics,
            makeTfm(readAfm(afm(file)), readEncoding(table.toString('latin1')), options),
          );
          files.set(
            `fonts/type1/public/cm-unicode/${file}.pfb`,
            read('type1/public', `${file}.pfb`),
          );
          files.set(`fonts/enc/dvips/cm-unicode/cmu-${code}.enc`, table);
          const postscript = /FontName (\S+)/.exec(afm(file))[1];
          const vector = /\/(\S+) \[/.exec(table.toString('latin1'))[1];
          mapLines.push(
            `${font} ${postscript} "${vector} ReEncodeFont" <cmu-${code}.enc <${file}.pfb`,
          );
        }
        return [series, shape, font];
      });
      // What the family lacks comes from its nearest relative.
      const nearest = {
        sc: family === 'cmr' ? null : codes.smallCaps ? 'cmr/*/sc' : 'cmr/*/n',
        sl: family === 'cmtt' ? 'cmtt/*/it' : `${family}/*/sl`,
        it: `${family}/*/${family === 'cmtt' ? 'it' : 'sl'}`,
      };
      for (const series of ['m', 'bx']) {
        for (const shape of ['sc', 'sl', 'it']) {
          if (styles.some(([s, h]) => s === series && h === shape)) continue;
          fonts.push([series, shape, `ssub*${nearest[shape].replace('*', series)}`]);
        }
      }
      for (const shape of SHAPES) fonts.push(['b', shape, `ssub*${family}/bx/${shape}`]);
      files.set(
        `tex/latex/texlive-wasm-fonts/${lower}${family}.fd`,
        fontTable(encoding, family, `CM Unicode for ${encoding}`, fonts, settingOf(family)),
      );
      files.set(
        `tex/latex/texlive-wasm-fonts/${lower}${LATIN_MODERN[family]}.fd`,
        nextToLatinModern(encoding, family),
      );
    }
  }
}

/** Greek: the usual CB fonts, at 10 pt only. All sizes would be 66 MB. */
function cbGreek(tables, archive, files, mapLines) {
  const map = fontLines(archive.get('fonts/map/dvips/cbfonts/cbgreek-full.map'));
  for (const [path, body] of tables) {
    const text = body.toString('latin1');
    const family = /\\DeclareFontFamily\{LGR\}\{(\w+)\}/.exec(text)?.[1];
    // The other tables ask for the sizes that are left out.
    if (!isFontTable(path) || !(family in LATIN_MODERN)) continue;
    files.set(
      path.replace(`lgr${family}.fd`, `lgr${LATIN_MODERN[family]}.fd`),
      nextToLatinModern('LGR', family),
    );
    const fonts = [];
    for (const [, series, shape, start] of text.matchAll(
      /^\\EC@family\{LGR\}\{\w+\}\{(\w+)\}\{(\w+)\}\s*\{(\w+)\}/gm,
    )) {
      const font = `${start}1000`;
      const file = /<(\S+\.pfb)/.exec(map.get(font) ?? '')?.[1];
      if (!SHAPES.includes(shape) || !file) continue;
      const metrics = `fonts/tfm/public/cbfonts/${font}.tfm`;
      files.set(metrics, archive.get(metrics));
      const outlines = `fonts/type1/public/cbfonts/${file}`;
      files.set(outlines, archive.get(outlines));
      mapLines.push(map.get(font));
      fonts.push([series, shape, font]);
    }
    for (const [, series, shape, font] of text
      .replace(/%\s*\n/g, '')
      .matchAll(
        /^\\DeclareFontShape\{LGR\}\{\w+\}\{(\w+)\}\{(\w+)\}\s*\{<->\s*(ssub\s*\*\s*\S+?)\}\{\}/gm,
      )) {
      fonts.push([series, shape, font]);
    }
    files.set(
      path,
      fontTable(
        'LGR',
        family,
        'CB Greek at one size, changed for texlive-wasm',
        fonts,
        settingOf(family),
      ),
    );
  }
}
