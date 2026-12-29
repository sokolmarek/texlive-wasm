import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');

const GUIDES = ['README.md', 'docs/tauri-mobile.md'];
const TEXTS = [
  ...GUIDES,
  'docs/development.md',
  'demo/README.md',
  'demo/index.html',
  'engine/patches/README.md',
  'scripts/cli.cjs',
  ...readdirSync(join(ROOT, 'demo/src'), { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path))
    .map((path) => `demo/src/${path.replaceAll('\\', '/')}`),
];

/** The TypeScript examples, with the line that each starts at. */
function examples(path: string) {
  const text = read(path);
  return [...text.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((match) => ({
    name: `${path}:${text.slice(0, match.index).split('\n').length + 1}`,
    code: match[1]!,
  }));
}

/** What an example leaves to its reader, or takes from the one before it. */
const READER = `
import type * as api from '@typeward/texlive-wasm';
declare global {
  const tex: api.EngineHandle;
  const engine: api.EngineHandle;
  const files: api.FileInput[];
  const pageOnScreen: number;
  const asset: (path: string) => string;
  const config: (id: api.EngineId) => api.EngineConfig;
  function show(pdf: Uint8Array, pages: number): void;
  function report(output: string, pages?: number): void;
}`;

describe('the examples', () => {
  const all = GUIDES.flatMap(examples);

  it('have no type errors in an app', () => {
    const sources = new Map([
      [join(ROOT, 'reader.ts'), READER],
      ...all.map(({ code }, i) => [join(ROOT, `example-${i}.ts`), code] as const),
    ]);
    const virtual = (path: string) => sources.get(join(path));
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      moduleDetection: ts.ModuleDetectionKind.Force,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
      types: ['node'],
      baseUrl: ROOT,
      paths: {
        '@typeward/texlive-wasm': ['src/index.ts'],
        '@typeward/texlive-wasm/tauri': ['src/tauri.ts'],
      },
    };
    const host = ts.createCompilerHost(options);
    const { fileExists, readFile } = host;
    host.fileExists = (path) => virtual(path) !== undefined || fileExists(path);
    host.readFile = (path) => virtual(path) ?? readFile(path);
    host.getSourceFile = (path, target) => {
      const text = host.readFile(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, target);
    };
    const program = ts.createProgram([...sources.keys()], options, host);
    const errors = all.flatMap(({ name }, i) =>
      ts
        .getPreEmitDiagnostics(program, program.getSourceFile(join(ROOT, `example-${i}.ts`)))
        .map((d) => `${name} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`),
    );
    expect(errors).toEqual([]);
  }, 60_000);

  it('give an engine the TeX tree and the data that it cannot start without', () => {
    for (const { name, code } of all.filter((e) => e.code.includes('enginePath'))) {
      expect(code, name).toContain('bundleUrl');
      if (/xelatex|bibtexu/.test(code)) expect(code, name).toContain('icuDataUrl');
    }
  });

  it('ask only for files that a release has', () => {
    const TEX = ['pdflatex', 'xelatex', 'lualatex'];
    const engines = [...TEX, 'bibtexu', 'xdvipdfmx', 'makeindex', 'biber'];
    const bundles = [
      'texmf',
      'texmf-pdflatex',
      'texmf-languages-pdflatex',
      ...TEX.map((id) => `texmf-core-${id}`),
    ];
    const installed = [
      ...['${id}', ...engines].map((id) => `${id}/emscripten/${id}.wasm`),
      'biber/emscripten/biber-vfs.tar.gz',
      'icudt78l.dat',
      ...bundles.map((name) => `${name}.tar.gz`),
    ];
    for (const { name, code } of all) {
      const urls = code.match(/[^'"`\s]*(?:\.wasm|\.dat|\.tar\.gz)(?=['"`])/g) ?? [];
      for (const url of urls) expect(installed, name).toContain(url);
    }
    const assets = [...engines.map((id) => `${id}-emscripten`), 'icudt78l.dat', ...bundles];
    for (const path of [...GUIDES, 'demo/README.md']) {
      for (const [, list] of read(path).matchAll(/--assets ([\w,.-]+)/g)) {
        for (const asset of list!.split(',')) expect(assets, path).toContain(asset);
      }
    }
  });
});

describe('the texts', () => {
  it.each(TEXTS)('%s names the package that exists, and no other release', (path) => {
    const text = read(path);
    expect(text).not.toMatch(/(?:npx|npm i|npm install) texlive-wasm/);
    expect(text).not.toMatch(/['`]texlive-wasm(?:\/tauri|@)/);
    // Every tag but that of the installed version is refused.
    expect(text).not.toMatch(/--tag v\d/);
  });

  it.each(TEXTS)('%s has no em dash', (path) => {
    expect(read(path)).not.toContain('\u2014');
  });

  it.each([...GUIDES, 'docs/development.md', 'demo/README.md'])('%s has no dead link', (path) => {
    const anchors = (text: string) =>
      [...text.matchAll(/^#+ (.*)$/gm)].map(([, title]) =>
        title!
          .toLowerCase()
          .replace(/[^\w\- ]/g, '')
          .replaceAll(' ', '-'),
      );
    for (const [, link] of read(path).matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
      const [file, anchor] = link!.split('#') as [string, string?];
      const target = file ? join(dirname(path), file) : path;
      expect(existsSync(join(ROOT, target)), link).toBe(true);
      if (anchor) expect(anchors(read(target)), link).toContain(anchor);
    }
  });
});

it('the demo gives the sizes of the README', () => {
  const megabytes = (size: string) => {
    const [, value, unit] = /([\d.]+) (MB|KB)/.exec(size)!;
    return (Number(value) / (unit === 'KB' ? 1000 : 1)).toFixed(1);
  };
  const table = [...read('README.md').matchAll(/^\| \w+ +\| `(\w+)\.wasm` +\| ([\d.]+ [MK]B)/gm)];
  expect(table).toHaveLength(7);
  for (const [, id, size] of table) {
    const manager = new RegExp(`${id}: '([^']+)'`).exec(read('demo/src/engine-manager.ts'));
    const about = new RegExp(`'${id}\\.wasm', '([^']+)'`).exec(read('demo/src/tabs/AboutTab.tsx'));
    expect(megabytes(manager![1]!), id).toBe(megabytes(size!));
    expect(megabytes(about![1]!), id).toBe(megabytes(size!));
  }
});
