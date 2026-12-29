import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as archivesModule from '../scripts/tds/archives.mjs';
// @ts-expect-error plain JavaScript without types
import * as noticesModule from '../scripts/tds/notices.mjs';
// @ts-expect-error plain JavaScript without types
import * as programsModule from '../scripts/tds/programs.mjs';
import { metric, type1Font } from './fonts';
import { buildTar, type TarSpec } from './helpers';

const tarFiles = archivesModule.tarFiles as (tar: Buffer) => Iterable<[string, Buffer]>;
const { BUNDLE_FILES } = noticesModule as { BUNDLE_FILES: string[] };
const bundleLicences = noticesModule.bundleLicences as (
  files: Map<string, Buffer>,
  pins: object,
  version: string,
  texts?: string,
) => Map<string, Buffer>;
const readPins = archivesModule.readPins as () => { groups: Record<string, object> };
const isProgram = programsModule.isProgram as (path: string, body: Buffer) => boolean;

const SCRIPTS = fileURLToPath(new URL('../scripts', import.meta.url));
const run = (script: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    encoding: 'utf8',
  });
  return { status, output: stdout + stderr };
};
const contentsOf = (archive: string) =>
  new Map(tarFiles(gunzipSync(readFileSync(archive)))) as Map<string, Buffer>;

const folders: string[] = [];
function folder(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'bundles-'));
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

const TREE = {
  'texmf/ls-R': 'a list of other files',
  'texmf/licenses/NOTICE': 'of an older bundle',
  'texmf/tex/latex/base/article.cls': 'class',
  'texmf/tex/latex/other/other.sty': 'other',
  'texmf/tex/latex/other/other.py': 'print()',
  'texmf/tex/latex/language/language.sty': 'language',
  'texmf/scripts/luaotfload/luaotfload-tool.lua': '#!/usr/bin/env texlua',
  'texmf/scripts/some/some': '#!/bin/sh',
  'texmf/scripts/some/some.jar': 'PK',
  'texmf/web2c/pdftex/pdflatex.fmt': 'format',
  'texmf/web2c/mktex.opt': 'MT_TOOL=1',
  'texmf-languages.list': 'tex/latex/language/language.sty\n',
};
/** The files of the bundle that these options make from a tree. */
function pack(options: string[], name: string, files: Record<string, string> = TREE) {
  const artifacts = folder(files);
  const { status, output } = run(
    'pack-tds.mjs',
    '--artifacts',
    artifacts,
    '--no-brotli',
    ...options,
  );
  expect(status, output).toBe(0);
  return contentsOf(join(artifacts, name));
}
const WHOLE: [string[], string] = [[], 'texmf.tar.gz'];
const CORE: [string[], string] = [
  ['--tier', 'core', '--engine', 'pdflatex'],
  'texmf-core-pdflatex.tar.gz',
];

describe('the licences in a bundle', () => {
  /** SHA-256 of the texts as their authors publish them. */
  const TEXTS = {
    'AGPL-3.0.txt': '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0',
    'Apache-2.0.txt': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    'Bitstream-Vera.txt': 'd6357e31d92a873b9c9cf68f4f3a475bc96fc6ae7d1365dc6ba7157fa3a124d4',
    'GPL-2.0.txt': 'edaef632cbb643e4e7a221717a6c441a4c1a7c918e6e4d56debc3d8739b233f6',
    'GPL-3.0.txt': '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986',
    'GUST-FONT-LICENSE.txt': '5eb61bb836bb1845ef668717cb15b382e997748ce2629e4388cc5e4c3fa4e433',
    'Go-fonts.txt': 'dc588a7ba9130043b67c2380cc03cc6644ed3557f6d5e8589b96acba1c64e343',
    'LGPL-2.1.txt': '20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95',
    'LPPL-1.3c.txt': 'c1ae6e179a6d28bbd5c483fbacc744acc75e922d598281dc3390aab26126e163',
    'OFL-1.1.txt': '1d361a8f8e8ce6e68457dcd93fb56e162e6baa3bbb7e7573a290d44399f6b57e',
    'XCharter-README.txt': 'c68060692e1742a2940c5445b078f670d7b8fd495978a6f51ecd7853f0ef0b22',
  };
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const licencesOf = (files: Map<string, Buffer>) =>
    [...files].filter(([name]) => name.startsWith('texmf/licenses/'));

  it('are the same in every bundle, whatever its tier takes', () => {
    const whole = new Map(licencesOf(pack(...WHOLE)));
    expect([...whole.keys()].sort()).toEqual(
      BUNDLE_FILES.map((name) => `texmf/licenses/${name}`).sort(),
    );
    for (const [name, digest] of Object.entries(TEXTS)) {
      expect(sha256(whole.get(`texmf/licenses/${name}`)!), name).toBe(digest);
    }
    expect(whole.get('texmf/licenses/NOTICE')!.toString()).toMatch(
      /^The TeX tree of texlive-wasm v/,
    );
    for (const [tier, name] of [
      ['full', 'texmf-pdflatex.tar.gz'],
      ['core', 'texmf-core-pdflatex.tar.gz'],
      ['languages', 'texmf-languages-pdflatex.tar.gz'],
    ]) {
      const files = pack(['--tier', tier!, '--engine', 'pdflatex'], name!);
      expect(new Map(licencesOf(files)), name).toEqual(whole);
      expect(files.has('texmf/tex/latex/other/other.sty')).toBe(tier === 'full');
    }
  });

  it('stop the packing when a text is missing or empty', () => {
    const texts = Object.fromEntries(Object.keys(TEXTS).map((name) => [name, 'text']));
    const { 'GPL-2.0.txt': _, ...others } = texts;
    const from = (files: Record<string, string>) => () =>
      bundleLicences(new Map(), readPins(), 'v1.0.0', folder(files));
    expect(from(texts)).not.toThrow();
    expect(from(others)).toThrow(/GPL-2\.0\.txt is missing/);
    expect(from({ ...others, 'GPL-2.0.txt': '' })).toThrow(/GPL-2\.0\.txt is empty/);
  });

  it('name every added package with its archive', () => {
    const list = bundleLicences(new Map(), readPins(), 'v1.0.0')
      .get('licenses/PACKAGES.txt')!
      .toString();
    for (const name of Object.values(readPins().groups).flatMap((group) => Object.keys(group))) {
      expect(list).toMatch(
        new RegExp(`^${name}: \\S.*\n  https://\\S+/archive/${name}\\.tar\\.xz$`, 'm'),
      );
    }
    expect(list).toContain('hyphen-slovak: gpl2 or later\n');
    expect(list).toContain('hyphen-thai: as the header of each pattern file says\n');
    expect(list).not.toMatch(/undefined|unknown/);
  });

  it('come with a notice of what asks for more than the others', () => {
    const gpl = '%!PS\n/Notice (Version 3.1, GPL) readonly def\neexec';
    const files = {
      'fonts/type1/public/newtx/a.pfb': gpl,
      'fonts/type1/public/newtx/three.pfb': '%!PS\n% Based on GNU FreeFonts. GNU 3.0\neexec',
      'fonts/type1/public/other/a.pfb': '%!PS\n/Notice (LPPL) readonly def\neexec GPL',
      'tex/latex/gnu/a.sty': '% under the GNU General Public License',
      'tex/latex/alike/a.sty': '% Creative Commons Attribution-ShareAlike 4.0',
      'bibtex/bst/aastex/aasjournal.bst':
        '% This file may not be distributed\n% in exchange for money',
      'bibtex/bst/hc/hc-de.bst': '% It may not be distributed in exchange for money.',
    };
    const notice = bundleLicences(
      new Map(Object.entries(files).map(([path, body]) => [path, Buffer.from(body)])),
      readPins(),
      'v1.0.0',
    )
      .get('licenses/NOTICE')!
      .toString();
    const sections = Object.fromEntries(
      notice
        .split(/\n\n(?=[A-Z][A-Z ,-]+\n\n)/)
        .map((section) => [section.slice(0, section.indexOf('\n')), section]),
    );
    const patterns = sections['HYPHENATION PATTERNS UNDER THE GNU GPL']!;
    expect(patterns).toMatch(/1995 Pavel Ševeček[^]*1992 Jana Chlebíková[^]*compiled into/);
    expect(patterns).toContain('/releases/tag/v1.0.0\n');
    expect(patterns).toContain('/archive/hyphen-slovak.tar.xz');
    expect(sections['FONTS UNDER THE GNU GPL']).toMatch(/^ {2}fonts\/type1\/public\/newtx$/m);
    expect(sections['FONTS UNDER THE GNU GPL']).toMatch(
      /name version 3[^]*\n\n {2}fonts\/type1\/public\/newtx\/three\.pfb\n\n/,
    );
    expect(notice).not.toContain('newtx/a.pfb');
    expect(notice).not.toContain('public/other');
    expect(sections['OTHER FILES THAT NAME A GNU LICENCE']).toMatch(/^ {2}tex\/latex\/gnu$/m);
    expect(sections['CREATIVE COMMONS ATTRIBUTION-SHAREALIKE']).toMatch(/^ {2}tex\/latex\/alike$/m);
    expect(sections['FILES THAT MAY NOT BE SOLD']).toMatch(
      /\n\n {2}bibtex\/bst\/aastex\/aasjournal\.bst\n {2}bibtex\/bst\/hc\/hc-de\.bst$/,
    );
    expect(sections['WHAT WAS CHANGED, AND WHAT WAS TAKEN IN PART']).toContain('lgr*.fd');
  });

  it('stop the release when they are not there', () => {
    const root = folder({});
    const paths = BUNDLE_FILES.filter((name) => name !== 'OFL-1.1.txt');
    writeFileSync(
      join(root, 'texmf-core-pdflatex.tar.gz'),
      gzipSync(buildTar(paths.map((name) => ({ path: `texmf/licenses/${name}`, content: 'a' })))),
    );
    const { status, output } = run('validate-artifacts.mjs', root);
    expect(status).toBe(1);
    expect(output).toMatch(/texmf-core-pdflatex\.tar\.gz: has no licenses\/OFL-1\.1\.txt$/m);
  });
});

describe('programs that need a computer', () => {
  it('are told from the files that an engine reads', () => {
    const text = Buffer.from('text');
    const script = Buffer.from('#!/usr/bin/env texlua');
    for (const path of ['pax.jar', 'a.sh', 'a.CMD', 'a.py', 'a.pl', 'a.tlu', 'libx.so']) {
      expect(isProgram(`scripts/a/${path}`, text), path).toBe(true);
    }
    expect(isProgram('scripts/a/a', script)).toBe(true);
    expect(isProgram('scripts/a/a.lua', script)).toBe(false);
    for (const path of ['tex/latex/a/a.sty', 'web2c/cp852-pl.tcx', 'scripts/a/README']) {
      expect(isProgram(path, text), path).toBe(false);
    }
  });

  it('are in no bundle, nor in its list of files', () => {
    const files = pack(...WHOLE);
    const names = [...files.keys()].filter((name) => !name.startsWith('texmf/licenses/')).sort();
    expect(names).toEqual([
      'texmf/ls-R',
      'texmf/scripts/luaotfload/luaotfload-tool.lua',
      'texmf/tex/latex/base/article.cls',
      'texmf/tex/latex/language/language.sty',
      'texmf/tex/latex/other/other.sty',
      'texmf/web2c/pdftex/pdflatex.fmt',
    ]);
    const list = files.get('texmf/ls-R')!.toString();
    expect(list).toContain('./tex/latex/other:\nother.sty\n');
    expect(list).not.toMatch(/\.py|\.jar|mktex/);
  });

  it('are taken out of the files of Biber, whose Perl files stay', () => {
    const long = `perl/lib/${'long/'.repeat(25)}`;
    const named = (path: string, content: string): TarSpec[] => [
      { path: '././@LongLink', type: 'gnu-long-name', content: `${path}\0` },
      { path: path.slice(0, 100), content },
    ];
    const root = folder({});
    const from = join(root, 'whole.tar.gz');
    const to = join(root, 'biber-vfs.tar.gz');
    const whole = buildTar([
      { path: 'perl/', type: 'dir' },
      ...named(`${long}Clone.so`, 'ELF'),
      ...named(`${long}Clone.pm`, 'package Clone;'),
      { path: 'perl/lib/bigrat.pl', content: 'perl' },
      { path: 'biber/bin/biber', content: '#!/usr/bin/perl' },
    ]);
    writeFileSync(from, gzipSync(whole));
    const { status, output } = run('strip-biber-vfs.mjs', from, to);
    expect(status, output).toBe(0);
    expect(output).toContain(`without ${long}Clone.so`);
    const files = Array.from(contentsOf(to), ([name, body]) => [name, body.toString()]);
    expect(files).toEqual([
      [`${long}Clone.pm`, 'package Clone;'],
      ['perl/lib/bigrat.pl', 'perl'],
      ['biber/bin/biber', '#!/usr/bin/perl'],
    ]);
  });

  it('stop the release', () => {
    const root = folder({});
    const archive = (name: string, ...paths: string[]) =>
      writeFileSync(join(root, name), gzipSync(buildTar(paths.map((path) => ({ path })))));
    archive('biber-vfs.tar.gz', 'perl/Clone.pl', 'perl/Clone.so');
    archive('texmf-core-pdflatex.tar.gz', 'texmf/tex/a.sty', 'texmf/tex/a.py', 'texmf/tex/a.jar');
    const { status, output } = run('validate-artifacts.mjs', root);
    expect(status).toBe(1);
    expect(output).toMatch(/biber-vfs\.tar\.gz: has programs for a computer: perl\/Clone\.so$/m);
    expect(output).toMatch(
      /core-pdflatex\.tar\.gz: has programs for a computer: texmf\/tex\/a\.py, texmf\/tex\/a\.jar$/m,
    );
  });
});

describe('the core bundle for pdfLaTeX', () => {
  it('has the metrics of the T1 fonts, where older trees have others', () => {
    const wanted = ['jknappen/ec/ecrm1000', 'jknappen/ec/tcrm1000', 'texlive-wasm/ectt0500'];
    // There are neither outlines nor pictures of the invisible fonts for slides.
    const others = ['jknappen/ec/ieclq8', 'public/bbm/bbm10'];
    const files = pack(...CORE, {
      ...TREE,
      ...Object.fromEntries(
        [...wanted, ...others].map((font) => [`texmf/fonts/tfm/${font}.tfm`, 'metric']),
      ),
    });
    const metrics = [...files.keys()].filter((path) => path.endsWith('.tfm'));
    expect(metrics.sort()).toEqual(wanted.map((font) => `texmf/fonts/tfm/${font}.tfm`));
  });

  it('has what a document reads that goes back to an older LaTeX', () => {
    const path = 'texmf/tex/generic/pdftex/glyphtounicode.tex';
    expect([...pack(...CORE, { ...TREE, [path]: 'text' }).keys()]).toContain(path);
  });
});

describe('a font with the metric of another one', () => {
  const FONTS = 13;
  /** A tree whose fonts are all drawn 500 wide, by the width in their metrics. */
  const tree = (width: number) => ({
    'texmf/tex/latex/base/article.cls': 'class',
    'texmf/fonts/map/pdftex/updmap/pdftex.map': Array.from(
      { length: FONTS },
      (_, i) => `test${i} Test "Vector ReEncodeFont" <vector.enc <test.pfb`,
    ).join('\n'),
    'texmf/fonts/enc/dvips/base/vector.enc': '/Vector [ /.notdef /one ] def',
    'texmf/fonts/type1/public/lm/test.pfb': type1Font({ glyphs: { one: 500 } }),
    ...Object.fromEntries(
      Array.from({ length: FONTS }, (_, i) => [
        `texmf/fonts/tfm/public/lm/test${i}.tfm`,
        metric([width]),
      ]),
    ),
  });

  it('stops the packing, with a list that is short', () => {
    const pack = (width: number) => {
      const artifacts = folder(tree(width));
      const result = run('pack-tds.mjs', '--artifacts', artifacts, '--no-brotli');
      return { ...result, archives: readdirSync(artifacts).filter((name) => name !== 'texmf') };
    };
    expect(pack(500)).toMatchObject({ status: 0, archives: ['texmf.tar.gz'] });
    const { status, output, archives } = pack(600);
    expect(status).toBe(1);
    expect(archives).toEqual([]);
    expect(output).toMatch(
      /texmf would have wrong metrics \(13\):\n {4}test0 is drawn by test\.pfb/,
    );
    expect(output).toMatch(/test9 is drawn by .*\n {4}and 3 more$/m);
  });

  it('stops the release, and every bundle is named', () => {
    const root = folder({});
    const bundle = (name: string, files: object) =>
      writeFileSync(
        join(root, name),
        gzipSync(
          buildTar([
            ...BUNDLE_FILES.map((file) => ({ path: `texmf/licenses/${file}`, content: 'a' })),
            ...Object.entries(files).map(([path, content]) => ({ path, content })),
          ]),
        ),
      );
    const { 'texmf/fonts/map/pdftex/updmap/pdftex.map': _, ...withoutMap } = tree(600);
    bundle('texmf-core-pdflatex.tar.gz', tree(500));
    // Its font map is in the core bundle.
    bundle('texmf-languages-pdflatex.tar.gz', withoutMap);
    bundle('texmf.tar.gz', tree(600));
    const { status, output } = run('validate-artifacts.mjs', root);
    expect(status).toBe(1);
    expect(output).toMatch(/^ok {4}texmf-core-pdflatex\.tar\.gz /m);
    for (const name of ['texmf-languages-pdflatex', 'texmf']) {
      expect(output).toMatch(
        new RegExp(
          `^FAIL {2}${name}\\.tar\\.gz: has wrong metrics \\(13\\):\n {4}test0 [^]*and 3 more$`,
          'm',
        ),
      );
    }
  });
});

describe('the format in a bundle', () => {
  /** An engine whose log is what its format says. */
  const ENGINE = `export default async () => {
    const files = new Map();
    return {
      FS: {
        mkdir() {},
        chdir() {},
        writeFile: (path, body) => files.set(path, body),
        readFile: (path) => files.get(path),
      },
      callMain(options) {
        const format = options.find((option) => option.startsWith('-fmt=')).slice(5);
        files.set('/project/main.log', files.get(format));
        process.exitCode = 0;
        return Buffer.from(files.get(format)).includes('stop') ? 1 : 0;
      },
    };
  };`;
  const FORMATS = {
    pdflatex: 'web2c/pdftex/pdflatex.fmt',
    xelatex: 'web2c/xetex/xelatex.fmt',
    lualatex: 'web2c/luatex/lualatex.fmt',
  };
  const LATEX = '\\edef\\fmtversion {2023-11-01}\n\\def\\patch@level{1}\n';
  const STABLE = 'LaTeX2e <2023-11-01> patch level 1\n';
  const DEVELOPMENT = 'LaTeX2e <2024-06-01> pre-release-0 (develop branch)\n';

  /** What the validation says to a bundle with these formats, line by line. */
  function validated(formats: Partial<typeof FORMATS>, engines = Object.keys(FORMATS)) {
    const root = folder({
      'package.json': '{"type":"module"}',
      ...Object.fromEntries(engines.map((name) => [`${name}/emscripten/${name}.js`, ENGINE])),
    });
    writeFileSync(
      join(root, 'texmf.tar.gz'),
      gzipSync(
        buildTar([
          ...BUNDLE_FILES.map((file) => ({ path: `texmf/licenses/${file}`, content: 'a' })),
          { path: 'texmf/tex/latex/base/latex.ltx', content: LATEX },
          ...Object.entries(formats).map(([engine, content]) => ({
            path: `texmf/${FORMATS[engine as keyof typeof FORMATS]}`,
            content,
          })),
        ]),
      ),
    );
    const { status, output } = run('validate-artifacts.mjs', root);
    // There is no real engine in the folder.
    expect(status).toBe(1);
    return output.split('\n').filter((line) => line.includes('texmf.tar.gz'));
  }

  it('is started by its engine, and is of the same LaTeX as the packages', () => {
    const all = { pdflatex: STABLE, xelatex: STABLE, lualatex: STABLE };
    expect(validated(all)).toEqual([expect.stringMatching(/^ok {4}texmf\.tar\.gz /)]);
    for (const [engine, format] of Object.entries(FORMATS)) {
      expect(validated({ ...all, [engine]: DEVELOPMENT }), engine).toEqual([
        `FAIL  texmf.tar.gz: ${format}: a development version: ${DEVELOPMENT.trim()}`,
      ]);
    }
  });

  it('is not taken for good when it cannot be started', () => {
    expect(validated({ xelatex: `${STABLE}stop` })).toEqual([
      'FAIL  texmf.tar.gz: web2c/xetex/xelatex.fmt: xelatex stops with 1: ',
    ]);
    expect(validated({ lualatex: STABLE }, ['pdflatex'])).toEqual([
      'FAIL  texmf.tar.gz: has web2c/luatex/lualatex.fmt, but not the lualatex.js to check it with',
    ]);
  });
});

describe('the archive of an engine', () => {
  const version = `v${JSON.parse(readFileSync(join(SCRIPTS, '../package.json'), 'utf8')).version}`;
  const lsTree = spawnSync('git', ['ls-tree', 'HEAD', '../vendor/texlive-source'], {
    cwd: SCRIPTS,
    encoding: 'utf8',
  }).stdout;
  const commit = lsTree.split(/\s/)[2]!;
  const release = (artifacts: string) =>
    run('pack-release.mjs', '--artifacts', artifacts, '--out', join(artifacts, 'release'));

  /** The files beside the engine, from the archives that a release would have. */
  function packed(engines: string[]) {
    const artifacts = folder(
      Object.fromEntries(
        engines.flatMap((engine) => [
          [`${engine}/emscripten/${engine}.js`, 'glue'],
          // Left by an earlier run.
          [`${engine}/emscripten/NOTICE`, 'old'],
          [`${engine}/emscripten/GPL-2.0.txt`, 'old'],
        ]),
      ),
    );
    const { status, output } = release(artifacts);
    expect(status, output).toBe(0);
    return Object.fromEntries(
      engines.map((engine) => {
        const archive = readFileSync(join(artifacts, `release/${engine}-emscripten.tar.gz`));
        const files = Array.from(tarFiles(gunzipSync(archive)), ([name, body]) => [
          name.slice(`${engine}/emscripten/`.length),
          body.toString(),
        ]);
        expect(new Set(files.map(([name]) => name)).size).toBe(files.length);
        return [engine, Object.fromEntries(files) as Record<string, string>];
      }),
    );
  }

  it('has the texts of its licences and says where its source is', () => {
    const texts = {
      pdflatex: ['GPL-2.0.txt', 'LGPL-2.1.txt'],
      xelatex: ['LGPL-2.1.txt', 'XeTeX-COPYING.txt'],
      lualatex: ['GPL-2.0.txt', 'LGPL-2.1.txt'],
      bibtexu: ['GPL-2.0.txt', 'LGPL-2.1.txt'],
      xdvipdfmx: ['GPL-2.0.txt', 'LGPL-2.1.txt'],
      makeindex: ['LGPL-2.1.txt', 'MakeIndex-COPYING.txt'],
      biber: [],
    };
    const engines = packed(Object.keys(texts));
    for (const [engine, names] of Object.entries(texts)) {
      const files = engines[engine]!;
      const notice = files['NOTICE']!;
      expect(Object.keys(files).sort()).toEqual(
        [`${engine}.js`, 'LICENSE.TL', 'NOTICE', ...names].sort(),
      );
      for (const name of names) {
        const text = readFileSync(join(SCRIPTS, 'data/licenses', name), 'utf8');
        expect(files[name] === text, `${engine}: ${name}`).toBe(true);
        expect(notice).toContain(name);
      }
      expect(notice).toContain(`https://github.com/sokolmarek/texlive-wasm/tree/${version}`);
      expect(notice).not.toMatch(/breakdown|undefined|null/);
      if (engine !== 'biber') {
        expect(commit).toMatch(/^[0-9a-f]{40}$/);
        expect(notice).toContain(`https://github.com/TeX-Live/texlive-source/tree/${commit}\n`);
      }
    }
    expect(engines['biber']!['NOTICE']).toMatch(/Biber 2\.\d+[^]*Artistic[^]*Perl 5\.\d+\.\d+/);
  });

  it('names each patch', () => {
    const notices = Object.values(packed(['pdflatex', 'xelatex', 'lualatex', 'makeindex']));
    const patches = readdirSync(join(SCRIPTS, '../engine/patches'));
    for (const patch of patches.filter((name) => name.endsWith('.patch'))) {
      expect(notices.some((files) => files['NOTICE']!.includes(`engine/patches/${patch}`))).toBe(
        true,
      );
    }
  });

  it('is not made next to a TeX tree that has no bundle', () => {
    const { status, output } = release(folder({ ...TREE, 'pdflatex/emscripten/a.js': 'glue' }));
    expect(status).toBe(1);
    expect(output).toContain('Run scripts/pack-tds.mjs first');
  });
});
