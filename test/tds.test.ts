import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as archivesModule from '../scripts/tds/archives.mjs';
// @ts-expect-error plain JavaScript without types
import * as fontsModule from '../scripts/tds/fonts.mjs';
// @ts-expect-error plain JavaScript without types
import * as languagesModule from '../scripts/tds/languages.mjs';
// @ts-expect-error plain JavaScript without types
import * as licencesModule from '../scripts/tds/licences.mjs';
// @ts-expect-error plain JavaScript without types
import * as tfmModule from '../scripts/tds/tfm.mjs';
// @ts-expect-error plain JavaScript without types
import { writeLsR as writeLsRUntyped } from '../scripts/ls-r.mjs';

type Files = Map<string, Buffer>;
type Archives = Record<string, Files>;
interface Pin {
  size: number;
  sha512: string;
  licence: string;
}

const readPins = archivesModule.readPins as () => {
  urls: string[];
  groups: Record<string, Record<string, Pin>>;
};
const openArchive = archivesModule.openArchive as (bytes: Buffer) => Files;
const tarFiles = archivesModule.tarFiles as (tar: Buffer) => Iterable<[string, Buffer]>;
const verified = archivesModule.verified as (name: string, bytes: Buffer, pin: object) => Buffer;
const { FONT_MAP } = fontsModule as { FONT_MAP: string };
const mergeFontMap = fontsModule.mergeFontMap as (map: Buffer, more: string[]) => Buffer;
const standInFonts = fontsModule.standInFonts as () => [string, string][];
const standIns = fontsModule.standIns as (
  tree: { get(path: string): Buffer | undefined },
  hasMetrics?: (font: string) => boolean,
) => { files: Files; mapLines: string[] };
const { WITHOUT_PATTERNS } = languagesModule as { WITHOUT_PATTERNS: string[] };
const languageDat = languagesModule.languageDat as (archives: Archives) => string;
const languageDatLua = languagesModule.languageDatLua as (archives: Archives) => string;
const patternFiles = languagesModule.patternFiles as (archives: Archives) => Files;
const refusedPatterns = languagesModule.refusedPatterns as (f: Files, read: string[]) => string[];
const refusedInFormat = languagesModule.refusedInFormat as (root: string, log: string) => string[];
const languageFiles = languagesModule.languageFiles as (archives: Archives) => {
  files: Files;
  mapLines: string[];
};
const underCopyleft = licencesModule.underCopyleft as (files: Files) => string[];
const makeTfm = tfmModule.makeTfm as (afm: object, encoding: string[], options: object) => Buffer;
const readAfm = tfmModule.readAfm as (text: string) => object;
const readEncoding = tfmModule.readEncoding as (text: string) => string[];
const cluster = tfmModule.cluster as (
  values: number[],
  most: number,
) => { table: number[]; index: Map<number, number> };
const writeLsR = writeLsRUntyped as (tree: string) => number;

const filesOf = (contents: Record<string, string>): Files =>
  new Map(Object.entries(contents).map(([path, body]) => [path, Buffer.from(body)]));
const archive = (name: string, files: Record<string, string> = {}, ...actions: string[]): Files =>
  filesOf({
    [`tlpkg/tlpobj/${name}.tlpobj`]: ['name x', ...actions.map((a) => `execute ${a}`)].join('\n'),
    ...files,
  });

const base = archive('hyphen-base', {
  'tex/generic/config/language.us': 'english hyphen.tex\n=usenglish\n',
  'tex/generic/config/language.us.lua': 'return {\n\t["english"]={},\n-- missing brace\n',
});

const folders: string[] = [];
function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'tds-'));
  folders.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}
afterEach(() => {
  for (const root of folders.splice(0)) rmSync(root, { recursive: true });
});

describe('the pinned archives', () => {
  const { groups, urls } = readPins();
  const pins = Object.values(groups).flatMap((group) => Object.entries(group));

  it('have a digest, a size and a licence', () => {
    expect(pins.length).toBeGreaterThan(500);
    for (const [name, pin] of pins) {
      expect(pin.sha512, name).toMatch(/^[0-9a-f]{128}$/);
      expect(pin.size, name).toBeGreaterThan(0);
    }
    for (const url of urls) expect(url).toMatch(/^https:\/\/.+\/2023\/tlnet-final$/);
  });

  it('are under a licence that lets anybody pass them on', () => {
    const free =
      /^(lppl[\d.a-c]*|mit|bsd\d?|apache2|ofl|pd|cc-by-\d(\.\d)?|cc0|other-free|gfl|knuth|artistic2?)$/;
    for (const group of ['packages', 'fonts']) {
      for (const [name, { licence }] of Object.entries(groups[group]!)) {
        // Libertine lets the user choose between the GPL and the OFL.
        const words = licence.split(' ').filter((word) => name !== 'libertine' || word !== 'gpl');
        for (const word of words) expect(word, `${name}: ${licence}`).toMatch(free);
      }
    }
  });

  it('have no patterns under a copyleft licence, but for Czech and Slovak', () => {
    for (const name of ['armenian', 'hungarian', 'indonesian', 'latvian', 'romanian']) {
      expect(groups['patterns']).not.toHaveProperty([`hyphen-${name}`]);
    }
    for (const name of ['czech', 'slovak']) {
      expect(groups['patterns']).toHaveProperty([`hyphen-${name}`]);
    }
  });

  it('include what their packages ask for, also on the site, which goes without the fonts', () => {
    // The thesis of smoke-packages.mjs loads the first one, asmeconf the second.
    expect(groups['packages']).toHaveProperty('fontawesome5');
    expect(groups['fonts']).toHaveProperty('newtxsf');
  });

  it('are refused when their bytes are others', () => {
    const bytes = Buffer.from('archive');
    const sha512 = createHash('sha512').update(bytes).digest('hex');
    expect(verified('a', bytes, { size: 7, sha512 })).toBe(bytes);
    const wrong = /a is not the pinned archive/;
    expect(() => verified('a', Buffer.from('Archive'), { size: 7, sha512 })).toThrow(wrong);
    expect(() => verified('a', bytes, { size: 8, sha512 })).toThrow(wrong);
  });

  it('are unpacked with long names, and never out of the tree', () => {
    const long = `tex/latex/${'long/'.repeat(30)}a.sty`;
    const root = folder({ [`texmf-dist/${long}`]: 'long', 'texmf-dist/tex/b.sty': 'b' });
    const tar = spawnSync('tar', ['--format=gnu', '-cf', '-', '-C', root, 'texmf-dist']).stdout;
    const names = [...tarFiles(tar)].map(([name]) => name).sort();
    expect(names).toEqual(['texmf-dist/tex/b.sty', `texmf-dist/${long}`]);
    const xz = (input: Buffer) => spawnSync('xz', ['-zc'], { input }).stdout;
    expect(openArchive(xz(tar)).get('tex/b.sty')?.toString()).toBe('b');
    const evil = Buffer.from(tar);
    const at = evil.indexOf('texmf-dist/tex/b.sty');
    evil.write('texmf-dist/../../b.s', at, 'latin1');
    expect(() => openArchive(xz(evil))).toThrow(/points out of the tree/);
  });
});

describe('the list of languages', () => {
  const czech =
    'AddHyphen \tname=czech \tlefthyphenmin=2 \trighthyphenmin=3 \tfile=loadhyph-cs.tex' +
    ' \tfile_patterns=hyph-cs.pat.txt \tfile_exceptions=hyph-cs.hyp.txt';

  it('has every language of the archives, with its other names', () => {
    const dat = languageDat({
      'hyphen-uk': archive(
        'uk',
        {},
        'AddHyphen \tname=ukenglish synonyms=british,UKenglish \tfile=loadhyph-en-gb.tex',
      ),
      'hyphen-cs': archive('cs', {}, czech),
      'hyphen-base': base,
    });
    expect(dat.slice(0, dat.indexOf(WITHOUT_PATTERNS[0]!))).toBe(
      'english hyphen.tex\n=usenglish\nczech loadhyph-cs.tex\nukenglish loadhyph-en-gb.tex\n=british\n=UKenglish\n',
    );
  });

  it('gives empty patterns to the languages whose own are left out', () => {
    const own = WITHOUT_PATTERNS.map((name) => `AddHyphen name=${name} file=own.tex`);
    const all = { 'hyphen-base': base, some: archive('some', {}, ...own) };
    const lines = languageDat(all).split('\n');
    for (const name of WITHOUT_PATTERNS) {
      // Without a line of its own babel would break its words by American rules.
      expect(lines.filter((line) => line.startsWith(`${name} `))).toEqual([`${name} zerohyph.tex`]);
      expect(languageDatLua(all)).not.toContain(`["${name}"]`);
    }
  });

  it('leaves each engine what is for it', () => {
    const all = {
      'hyphen-base': base,
      'hyphen-cs': archive('cs', {}, czech, 'AddHyphen name=lua file=lua.tex databases=def,lua'),
      'hyphen-mn': archive(
        'mn',
        {},
        'AddHyphen name=dat file=dat.tex databases=dat',
        'AddHyphen name=old file=old.tex luaspecial="disabled:8-bit only"',
      ),
    };
    expect(languageDat(all)).toContain('dat dat.tex');
    expect(languageDat(all)).not.toContain('lua lua.tex');
    const lua = languageDatLua(all);
    expect(lua).toContain('["lua"]');
    expect(lua).not.toContain('["dat"]');
    expect(lua).toContain('special="disabled:8-bit only"');
    expect(lua).toContain('patterns="hyph-cs.pat.txt"');
    expect(lua).toContain('hyphenation="hyph-cs.hyp.txt"');
    expect(lua.trimEnd().endsWith('}')).toBe(true);
  });
});

describe('the licences of the patterns', () => {
  const header = (names: string[], more = '') =>
    `% title: x\n% licence:\n${names.map((n) => `%     -\n%         name: ${n}\n`).join('')}` +
    `% hyphenmins:\n%     name: MIT\n${more}% ====\n\\patterns{\na1b\n}\n`;
  const inTree = (contents: Record<string, string>) =>
    filesOf(
      Object.fromEntries(Object.entries(contents).map(([n, s]) => [`tex/generic/hyphen/${n}`, s])),
    );
  const refused = (contents: Record<string, string>, read = Object.keys(contents)) =>
    refusedPatterns(
      inTree(contents),
      read.map((name) => `tex/generic/hyphen/${name}`),
    ).map((path) => path.split('/').at(-1));

  it('refuses copyleft and unknown ones, and lets only Czech and Slovak through', () => {
    expect(
      refused({
        'hyph-id.tex': header(['GPL']),
        'hyph-lv.tex': header(['LGPL', 'GPL']),
        'hyph-hu.tex': header(['MPL', 'GPL', 'LGPL']),
        'hyph-ro.tex': header(['[None]']),
        'ibyhyph.tex': '\\patterns{%\n2+\n}',
        'hyph-cs.tex': header(['GPL']),
        'hyph-sk.tex': header(['GPL']),
        'hyph-pl.tex': header(['MIT']),
        'hyph-ga.tex': header(['GPL', 'MIT']),
      }),
    ).toEqual(['hyph-id.tex', 'hyph-lv.tex', 'hyph-hu.tex', 'hyph-ro.tex', 'ibyhyph.tex']);
  });

  it('follows a file to the one that states its licence', () => {
    const older = '%     legacy_patterns: grphyph5.tex\n';
    const made = (from: string) => `% auto-generated from ${from}\n\\patterns{\na1b\n}`;
    const files = {
      'hyph-el-polyton.tex': header(['LPPL'], older),
      'grphyph5.tex': '\\patterns{a1b}',
      'hyph-id.tex': header(['GPL']),
      'hyph-el-polyton.ec.tex': made('hyph-el-polyton.tex'),
      'hyph-id.ec.tex': made('hyph-id.tex'),
      'hyph-quote-el-polyton.tex': '\\patterns{b1c}',
      'hyph-quote-id.tex': '\\patterns{b1c}',
    };
    const read = Object.keys(files).filter((name) => !name.startsWith('hyph-el'));
    expect(refused(files, read)).toEqual(['hyph-id.tex', 'hyph-id.ec.tex', 'hyph-quote-id.tex']);
  });

  it('takes the text versions away with the patterns', () => {
    const folderOf = 'tex/generic/hyph-utf8/patterns';
    const files = patternFiles({
      some: archive('some', {
        [`${folderOf}/tex/hyph-id.tex`]: header(['GPL']),
        [`${folderOf}/txt/hyph-id.pat.txt`]: 'a1b',
        [`${folderOf}/txt/hyph-id.hyp.txt`]: 'a-b',
        [`${folderOf}/tex/hyph-pl.tex`]: header(['MIT']),
        [`${folderOf}/txt/hyph-pl.pat.txt`]: 'a1b',
      }),
    });
    expect([...files.keys()].map((path) => path.split('/').at(-1))).toEqual([
      'hyph-pl.tex',
      'hyph-pl.pat.txt',
    ]);
  });

  it('looks at what TeX read for the format', () => {
    const root = folder({
      'tex/generic/hyphen/hyph-id.tex': header(['GPL']),
      'tex/generic/hyph-utf8/hyph-pl.tex': header(['MIT']),
    });
    const read = '(/texmf-dist/tex/generic/hyph-utf8/hyph-pl.tex\nEC)';
    expect(refusedInFormat(root, read)).toEqual([]);
    expect(refusedInFormat(root, `${read} (/texmf-dist/tex/generic/hyphen/hyph-id.tex)`)).toEqual([
      'tex/generic/hyphen/hyph-id.tex',
    ]);
  });
});

/** A font file that holds nothing but the names it has for itself. */
function sfnt(...names: string[]): Buffer {
  const utf16 = names.map((name) => Buffer.from(name, 'utf16le').swap16());
  const table = Buffer.alloc(6 + names.length * 12);
  table.writeUInt16BE(names.length, 2);
  table.writeUInt16BE(table.length, 4);
  let at = 0;
  utf16.forEach((bytes, i) => {
    table.writeUInt16BE(3, 6 + i * 12);
    table.writeUInt16BE(bytes.length, 6 + i * 12 + 8);
    table.writeUInt16BE(at, 6 + i * 12 + 10);
    at += bytes.length;
  });
  const head = Buffer.alloc(28);
  head.writeUInt16BE(1, 4);
  head.write('name', 12, 'latin1');
  head.writeUInt32BE(28, 20);
  return Buffer.concat([head, table, ...utf16]);
}

describe('the licences of what is added', () => {
  const type1 = (header: string) => Buffer.from(`\x80\x01%!PS\n${header}\ncurrentfile eexec GPL `);

  it('refuses texts under a GNU licence', () => {
    const texts = {
      'tex/a.sty': '% the GNU LESSER GENERAL\n% PUBLIC LICENSE, either',
      'tex/b.sty': '% Under the GPL.',
      'tex/c.sty': '% 2. under the GNU Public License.',
      'tex/d.sty': '% License: GPLv3+',
      'tex/e.lua': '-- License: GPL-2.0-only',
      'tex/f.sty': '% GNU Free Documentation License',
    };
    expect(underCopyleft(filesOf(texts))).toEqual(Object.keys(texts));
  });

  it('refuses texts that have to stay under the licence they came with', () => {
    const texts = {
      'tex/a.sty': '% Based on code by somebody, CC-by-sa-3.0:',
      'tex/b.sty': '% Creative Commons Attribution-ShareAlike 4.0',
      'tex/c.sty': '% Lizenz: Creative Commons by-nc-sa Version 4.0',
      'tex/d.sty': '% Creative Commons Attribution-Share Alike 3.0',
      'tex/e.sty': '% http://creativecommons.org/licenses/by-sa/3.0/',
    };
    expect(underCopyleft(filesOf(texts))).toEqual(Object.keys(texts));
  });

  it('reads the header of a font', () => {
    const files: Files = new Map([
      ['fonts/type1/public/a/gpl.pfb', type1('/Notice (Version 3.0, GPL) readonly def')],
      ['fonts/type1/public/a/gnu.pfb', type1('%Copyright: GNUFreeFont, GNU 3.0')],
      [
        'fonts/type1/public/a/two.pfb',
        type1('%Copyright: GNU General Public\n%Copyright: License'),
      ],
      ['fonts/type1/public/a/free.pfb', type1('/Notice (SIL Open Font License) readonly def')],
      ['fonts/opentype/public/a/gpl.otf', sfnt('A Font', 'GNU General Public License')],
      ['fonts/truetype/public/a/gpl.ttf', sfnt('Under the GPL')],
      ['fonts/truetype/public/a/free.ttf', sfnt('A Font', 'Open Font License')],
    ]);
    expect(underCopyleft(files)).toEqual([...files.keys()].filter((p) => !p.includes('free')));
  });

  it('lets other licences and other words through', () => {
    const texts = {
      'tex/a.sty': '% LPPL 1.3 or later, by <somebody@gnu.org>',
      'tex/b.sty': '\\newcommand{\\gplus}{} \\newcommand{\\ccShareAlike}{}',
      'tex/logo.pdf': 'Producer (GPL Ghostscript 9.18)',
      'fonts/tfm/a.tfm': 'x GPL x',
      'fonts/enc/a.enc': '/copyright /copyleft /logicalnot',
    };
    expect(underCopyleft(filesOf(texts))).toEqual([]);
  });

  it('knows newtx, newpx and what offers another licence, and nothing near them', () => {
    const gpl = type1('/Notice (Version 3.0, GPL) readonly def');
    const known = [
      'fonts/type1/public/newtx/txsys.pfb',
      'fonts/type1/public/newpx/pxsys.pfb',
      'fonts/type1/public/libertine/LinLibertineT.pfb',
      'tex/generic/babel-hungarian/magyar.ldf',
      'tex/latex/iscram/iscram.cls',
      'tex/latex/acmart/acmart.cls',
    ];
    const others = [
      'fonts/type1/public/newzx/txsys.pfb',
      'fonts/type1/public/newtxtt/tt.pfb',
      'tex/latex/newtx/newtxmath.sty',
      'tex/generic/babel-hungarian/other.ldf',
      'tex/latex/acmart/acmcopyright.sty',
    ];
    const files = new Map([...known, ...others].map((path) => [path, gpl]));
    expect(underCopyleft(files)).toEqual(others);
  });

  it('has no package whose code has to stay under CC BY-SA or CC BY-NC-SA', () => {
    const { packages } = readPins().groups;
    for (const name of ['novel', 'schule']) expect(packages).not.toHaveProperty(name);
  });
});

describe('the font map', () => {
  it('has one line for each font', () => {
    const map = Buffer.from('% comment\nlmr10 LMRoman10 <lm.pfb\n');
    const merged = mergeFontMap(map, [
      'dsrom10 DSRom <ds.pfb',
      'lmr10 Other <x.pfb',
      'dsrom10 Again <y.pfb',
    ]);
    expect(merged.toString()).toBe('% comment\nlmr10 LMRoman10 <lm.pfb\ndsrom10 DSRom <ds.pfb\n');
  });

  it('stands in for a missing size with the nearest smaller design', () => {
    const fonts = new Map(standInFonts());
    expect(fonts.get('ecrm1095')).toBe('ec-lmr10');
    expect(fonts.get('ecrm1440')).toBe('ec-lmr12');
    expect(fonts.get('ecrm3583')).toBe('ec-lmr17');
    expect(fonts.get('ecti0500')).toBe('ec-lmri7');
    expect(fonts.get('tcrm1000')).toBe('ts1-lmr10');
    expect(fonts.get('ectt0800')).toBe('ec-lmtt8');
  });

  it('gives the T1 fonts the outlines of Latin Modern, and metrics where they have none', () => {
    const sources = new Set(standInFonts().map(([, source]) => source));
    const tree = filesOf({
      [FONT_MAP]: [...sources].map((s) => `${s} Name <${s}.pfb`).join('\n'),
      ...Object.fromEntries([...sources].map((s) => [`fonts/tfm/public/lm/${s}.tfm`, s])),
    });
    const { files, mapLines } = standIns(tree, (font) => font === 'ecrm1000');
    expect(mapLines).toContain('ecrm1000 Name <ec-lmr10.pfb');
    expect(files.has('fonts/tfm/texlive-wasm/ecrm1000.tfm')).toBe(false);
    expect(files.get('fonts/tfm/texlive-wasm/ecrm1095.tfm')?.toString()).toBe('ec-lmr10');
    tree.delete('fonts/tfm/public/lm/ec-lmr10.tfm');
    expect(() => standIns(tree)).toThrow(/has no ec-lmr10/);
  });
});

const AFM = [
  'FontName Test',
  'ItalicAngle 0',
  'XHeight 431',
  'C 32 ; WX 333 ; N space ; B 0 0 0 0 ;',
  'C 102 ; WX 306 ; N f ; B 26 0 372 705 ;',
  'C 105 ; WX 278 ; N i ; B 33 0 247 657 ;',
  'C -1 ; WX 556 ; N f_i ; B 27 0 527 705 ;',
  'C 112 ; WX 556 ; N p ; B 28 -194 522 442 ;',
  'C -1 ; WX 0 ; N mark ; B -300 500 -200 700 ;',
  'KPX f p -20',
].join('\n');
const ENCODING = '% [ /not /these ]\n/Vector [ /.notdef /space /f /i /fi /f_i /p /mark ] def';

/** The numbers of a TFM file, as TeX reads them. */
function readTfm(tfm: Buffer) {
  const [words, header, first, last, widths, heights, depths, italics, steps, kerns, , params] =
    Array.from({ length: 12 }, (_, i) => tfm.readInt16BE(i * 2)) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
  const chars = 6 + header;
  const tables = chars + (last - first + 1);
  const value = (word: number) => Math.round((tfm.readInt32BE(word * 4) / 2 ** 20) * 1000);
  const stepsAt = tables + widths + heights + depths + italics;
  const info = (code: number) => {
    const at = (chars + code - first) * 4;
    return [tfm[at]!, tfm[at + 1]!, tfm[at + 2]!, tfm[at + 3]!] as const;
  };
  return {
    words,
    used: stepsAt + steps + kerns + params,
    width: (code: number) => value(tables + info(code)[0]),
    exists: (code: number) => info(code)[0] !== 0,
    depth: (code: number) => value(tables + widths + heights + (info(code)[1] & 15)),
    program(code: number) {
      if ((info(code)[2] & 3) !== 1) return [];
      const jump = (stepsAt + info(code)[3]) * 4;
      const found: object[] = [];
      for (let at = tfm[jump + 2]! * 256 + tfm[jump + 3]!; ; at++) {
        const step = (stepsAt + at) * 4;
        const [skip, next, kind, rest] = [...tfm.subarray(step, step + 4)] as [
          number,
          number,
          number,
          number,
        ];
        const kern = () => value(stepsAt + steps + (kind - 128) * 256 + rest);
        found.push(kind < 128 ? { next, becomes: rest } : { next, kern: kern() });
        if (skip >= 128) return found;
      }
    },
  };
}

describe('font metrics', () => {
  const encoding = readEncoding(ENCODING);

  it('reads the glyph names of an encoding', () => {
    expect(encoding).toEqual(['.notdef', 'space', 'f', 'i', 'fi', 'f_i', 'p', 'mark']);
  });

  it('writes widths, depths, ligatures and kerns that TeX can read', () => {
    const tfm = makeTfm(readAfm(AFM), encoding, { scheme: 'TeX TEST' });
    const read = readTfm(tfm);
    expect(tfm.length).toBe(read.words * 4);
    expect(read.used).toBe(read.words);
    expect([read.width(1), read.width(2), read.width(5)]).toEqual([333, 306, 556]);
    expect(read.depth(6)).toBe(194);
    expect(read.program(2)).toEqual([
      { next: 3, becomes: 5 },
      { next: 6, kern: -20 },
    ]);
  });

  it('tells a character without a width from one that does not exist', () => {
    const read = readTfm(makeTfm(readAfm(AFM), encoding, { scheme: 'TeX TEST' }));
    expect([read.exists(7), read.width(7)]).toEqual([true, 0]);
    expect(read.exists(4)).toBe(false);
  });

  it('keeps the letters of a typewriter font apart', () => {
    const read = readTfm(makeTfm(readAfm(AFM), encoding, { scheme: 'TeX TEST', mono: true }));
    expect(read.program(2)).toEqual([]);
  });

  it('brings many heights down to the number that fits', () => {
    const values = Array.from({ length: 200 }, (_, i) => i * 5);
    const { table, index } = cluster(values, 15);
    expect(table.length).toBeLessThanOrEqual(16);
    for (const value of values) {
      expect(Math.abs(table[index.get(value)!]! - value)).toBeLessThan(40);
    }
  });
});

describe('the files of the languages', () => {
  const styles = 'rm sl ti bx bl bi ss si sx so tt st it tb tx'.split(' ');
  const greek = (family: string) =>
    `\\DeclareFontFamily{LGR}{${family}}{}\n\\EC@family{LGR}{${family}}{m}{n}{grmn}\n`;
  const archives: Archives = {
    'cm-unicode': archive('cm-unicode', {
      ...Object.fromEntries(
        styles.flatMap((style) => [
          [`fonts/afm/public/cm-unicode/cmun${style}.afm`, AFM],
          [`fonts/type1/public/cm-unicode/cmun${style}.pfb`, 'font'],
        ]),
      ),
      ...Object.fromEntries(
        ['la', 'lasc', 'vn'].map((code) => [
          `fonts/enc/dvips/cm-unicode/cmu-${code}.enc`,
          ENCODING,
        ]),
      ),
    }),
    cbfonts: archive('cbfonts', {
      'fonts/map/dvips/cbfonts/cbgreek-full.map': 'grmn1000 GRMN <grmn1000.pfb\n',
      'fonts/tfm/public/cbfonts/grmn1000.tfm': 'metrics',
      'fonts/type1/public/cbfonts/grmn1000.pfb': 'outlines',
    }),
    'cbfonts-fd': archive('cbfonts-fd', {
      'tex/latex/cbfonts-fd/lgrcmr.fd': greek('cmr'),
      'tex/latex/cbfonts-fd/lgrlmr.fd': '\\DeclareFontFamily{LGR}{lmr}{} <15-> grmn1728',
      'tex/latex/cbfonts-fd/lgrlcmss.fd': '\\DeclareFontFamily{LGR}{lcmss}{} <15-> gmmn1728',
    }),
    some: archive(
      'some',
      {
        'tex/latex/some/some.sty': 'new',
        'doc/latex/some/some.pdf': 'manual',
        'fonts/map/dvips/some/some.map': '% fonts\nsome10 Some <some.pfb\n',
      },
      'addMap some.map',
    ),
  };
  const { files, mapLines } = languageFiles(archives);
  const table = (path: string) => files.get(path)?.toString();

  it('takes a package with its font map, without what nothing reads', () => {
    const of = [...files.keys()].filter((path) => path.includes('/some/'));
    expect(of).toEqual(['tex/latex/some/some.sty', 'fonts/map/dvips/some/some.map']);
    expect(mapLines).toContain('some10 Some <some.pfb');
  });

  it('makes Cyrillic fonts from CM Unicode', () => {
    expect(mapLines).toContain('cmunrm-t2a Test "Vector ReEncodeFont" <cmu-la.enc <cmunrm.pfb');
    expect(table('tex/latex/texlive-wasm-fonts/t2acmr.fd')).toContain(
      '\\DeclareFontShape{T2A}{cmr}{bx}{it}{<->cmunbi-t2a}{}',
    );
  });

  it('has Greek at one size, and no table that asks for another', () => {
    expect(table('tex/latex/cbfonts-fd/lgrcmr.fd')).toContain('{m}{n}{<->grmn1000}{}');
    expect(table('tex/latex/cbfonts-fd/lgrlmr.fd')).toContain('{m}{n}{<->ssub*cmr/m/n}{}');
    expect(files.has('tex/latex/cbfonts-fd/lgrlcmss.fd')).toBe(false);
    expect(mapLines).toContain('grmn1000 GRMN <grmn1000.pfb');
  });
});

describe('the site', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/deploy-site.yml', import.meta.url),
    'utf8',
  );

  it('makes a new TeX tree when one of the scripts behind it changes', () => {
    const [, key] = /key: tds-.*hashFiles\((.*)\)/.exec(workflow)!;
    const inputs = Array.from(key!.matchAll(/'([^']+)'/g), ([, path]) => path);
    expect(inputs).toEqual([
      'scripts/fetch-tds.sh',
      'scripts/add-packages.mjs',
      'scripts/ls-r.mjs',
      'scripts/tds/**',
      'scripts/data/texlive-packages.json',
    ]);
    // An older tree would bring back what was taken out since.
    expect(workflow).not.toMatch(/^\s*restore-keys:/m);
  });
});

it('lists the tree for kpathsea, without the list itself', () => {
  const root = folder({ 'tex/b/two.sty': '', 'tex/a.sty': '', 'ls-R': 'old' });
  writeLsR(root);
  expect(readFileSync(join(root, 'ls-R'), 'utf8')).toBe(
    '% ls-R -- filename database for kpathsea; do not change this line.\n' +
      '\n./:\ntex\n\n./tex:\na.sty\nb\n\n./tex/b:\ntwo.sty\n',
  );
});
