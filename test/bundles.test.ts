import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as archivesModule from '../scripts/tds/archives.mjs';
// @ts-expect-error plain JavaScript without types
import * as programsModule from '../scripts/tds/programs.mjs';
import { buildTar, type TarSpec } from './helpers';

const tarFiles = archivesModule.tarFiles as (tar: Buffer) => Iterable<[string, Buffer]>;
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
function folder(files: Record<string, string>): string {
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
