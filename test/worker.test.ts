/**
 * Worker filesystem orchestration, driven against a fake Emscripten module
 * (test/worker-fs.ts) that reproduces the real WASMFS semantics.
 *
 * The headline case is the lazy TDS mount. It is worth a test with teeth:
 * the eager fallback still produces the right PDF, so when the mount broke it
 * broke silently — the only symptom was a quarter of a gigabyte of heap per
 * engine instance.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { WorkerImpl, type BackendHost, type BackendMeta } from '../src/core/worker';
import { createRestoreEngine } from './restore-engine';
import { createFakeModule, type FakeFs, type FakeModuleOptions } from './worker-fs';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);

// The worker imports its glue by URL. This stand-in delegates to whatever the
// current test installed, so each test gets a module with its own behavior.
declare global {
  // eslint-disable-next-line no-var
  var __texliveFakeFactory: ((opts: unknown) => Promise<unknown>) | undefined;
}

let tmp: string;
let enginePath: string;
/** Every module the worker built, newest last: a run makes one per attempt. */
let instances: ReturnType<typeof createFakeModule>[] = [];

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'texlive-wasm-test-'));
  writeFileSync(
    join(tmp, 'engine.js'),
    'export default async function factory(opts) { return globalThis.__texliveFakeFactory(opts); }\n',
  );
  // resolveEngineGlueUrl() derives the glue URL from the .wasm path.
  enginePath = pathToFileURL(join(tmp, 'engine.wasm')).href;
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

afterEach(() => {
  instances = [];
  globalThis.__texliveFakeFactory = undefined;
  vi.restoreAllMocks();
});

function installEngine(options: FakeModuleOptions = {}): void {
  globalThis.__texliveFakeFactory = async () => {
    const module = createFakeModule(options);
    instances.push(module);
    return module;
  };
}

function lastStats() {
  return instances[instances.length - 1]!.__stats;
}

/** A TDS with just enough in it to satisfy the pdflatex format check. */
function tdsMap(extra: Record<string, string> = {}): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>([
    ['web2c/pdftex/pdflatex.fmt', enc('FORMAT BYTES')],
    ['tex/latex/base/article.cls', enc('CLASS BYTES')],
  ]);
  for (const [path, content] of Object.entries(extra)) files.set(path, enc(content));
  return files;
}

function hostFor(tds: Map<string, Uint8Array>): { host: BackendHost; meta: BackendMeta[] } {
  const strip = (p: string) => p.replace(/^\/+/, '');
  return {
    host: {
      read: async (_i, path) => tds.get(strip(path)) ?? null,
      exists: async (_i, path) => tds.has(strip(path)),
      list: async () => [...tds.keys()],
      init: async () => {},
      dispose: async () => {},
    },
    meta: [{ id: 'test', hasList: true, hasInit: false, hasDispose: false }],
  };
}

/** A pdflatex that emits a log and a PDF and leaves the sources alone. */
const producesPdf = (args: string[], fs: FakeFs): number => {
  fs.writeFile('/project/main.log', 'This is pdfTeX\nOutput written on main.pdf');
  fs.writeFile('/project/main.pdf', '%PDF-1.5 FAKE');
  void args;
  return 0;
};

describe('worker: lazy TDS mount', () => {
  it('mounts the tree lazily and copies none of it into the wasm heap', async () => {
    installEngine({ callMain: producesPdf });
    const tds = tdsMap();
    const { host, meta } = hostFor(tds);
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    const result = await worker.run({
      args: ['main.tex'],
      files: [{ path: 'main.tex', content: 'doc' }],
    });

    expect(result.lazyTds).toBe(true);
    const stats = lastStats();
    expect(stats.mounted).toBe(true);
    // Every TDS file became a lazy node; none of their bytes went through the heap.
    expect(stats.touched).toBe(tds.size);
    expect(stats.eagerTdsBytes).toBe(0);
    // The mount must be the FIRST thing to touch /texmf-dist. Creating the
    // directory first makes wasmfs_create_directory return -EEXIST, which is
    // precisely how lazy mounting was disabled without anyone noticing.
    expect(stats.events[0]).toBe('mount ok');
    expect(stats.events).not.toContain('mount EEXIST');
  });

  it('serves file contents through the JS handler once mounted', async () => {
    let seen: string | undefined;
    installEngine({
      callMain: (_args, fs) => {
        seen = dec(fs.readFile('/texmf-dist/tex/latex/base/article.cls'));
        fs.writeFile('/project/main.log', 'ok');
        fs.writeFile('/project/main.pdf', 'PDF');
        return 0;
      },
    });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);
    await worker.run({ args: ['main.tex'], files: [{ path: 'main.tex', content: 'doc' }] });

    expect(seen).toBe('CLASS BYTES');
  });

  it('falls back to eager materialization — loudly — on a pre-lazy artifact', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installEngine({ callMain: producesPdf, withoutLazyBackend: true });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    const result = await worker.run({
      args: ['main.tex'],
      files: [{ path: 'main.tex', content: 'doc' }],
    });

    expect(result.lazyTds).toBe(false);
    expect(lastStats().eagerTdsBytes).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('materializing the TeX tree eagerly'),
    );
  });

  it('honors lazyTds: false', async () => {
    installEngine({ callMain: producesPdf });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init(
      { engineId: 'pdflatex', config: { enginePath, lazyTds: false }, backendMeta: meta },
      host,
    );

    const result = await worker.run({
      args: ['main.tex'],
      files: [{ path: 'main.tex', content: 'doc' }],
    });

    expect(result.lazyTds).toBe(false);
    expect(lastStats().eagerTdsBytes).toBeGreaterThan(0);
  });
});

describe('worker: run', () => {
  it('returns what the engine produced, not the inputs it was handed', async () => {
    installEngine({ callMain: producesPdf });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    const result = await worker.run({
      args: ['main.tex'],
      files: [
        { path: 'main.tex', content: 'doc' },
        // A big unchanged asset must not ride back across the boundary.
        { path: 'figures/plot.png', content: new Uint8Array(4096) },
      ],
    });

    expect([...result.outputs.keys()].sort()).toEqual(['main.log', 'main.pdf']);
    expect(dec(result.outputs.get('main.pdf'))).toBe('%PDF-1.5 FAKE');
  });

  it.each([
    ['pdflatex', ['main.tex']],
    ['xdvipdfmx', ['-o', 'main.pdf', 'main.xdv']],
  ] as const)('returns the PDF of %s also when the caller has the same', async (id, args) => {
    installEngine({ callMain: (_args, fs) => (fs.writeFile('/project/main.pdf', 'PDF'), 0) });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: id, config: { enginePath }, backendMeta: meta }, host);
    const files = [
      { path: 'main.xdv', content: 'pages' },
      { path: 'main.pdf', content: 'PDF' },
    ];
    const { outputs } = await worker.run({ args: [...args], files });
    expect([...outputs.keys()]).toEqual(['main.pdf']);
  });

  it('does not take an old PDF for a new one when the engine made none', async () => {
    installEngine({ callMain: (_args, fs) => (fs.writeFile('/project/main.log', '! error'), 1) });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'lualatex', config: { enginePath }, backendMeta: meta }, host);
    const { outputs, log } = await worker.run({
      args: ['-fmt=mine', 'main.tex'],
      files: [
        { path: 'main.pdf', content: 'old' },
        { path: 'main.log', content: 'old' },
      ],
    });
    expect([...outputs.keys()]).toEqual(['main.log']);
    expect(log).toBe('! error');
  });

  it.each([
    ['with restore points', () => createRestoreEngine(undefined, 1, { 'main.log': 'the log' })],
    [
      'without',
      () =>
        createFakeModule({
          callMain: (_args, fs) => (fs.writeFile('/project/sub/main.log', 'the log'), 0),
        }),
    ],
  ])('finds the log in the folder where the engine works, %s', async (_name, make) => {
    globalThis.__texliveFakeFactory = async () => make();
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);
    const files = [{ path: 'sub/main.tex', content: 'doc' }];
    for (let i = 0; i < 3; i++) {
      const { log, outputs } = await worker.run({ args: ['main.tex'], cwd: '/project/sub', files });
      expect(log).toBe('the log');
      for (const [path, content] of outputs) files.push({ path, content: dec(content)! });
    }
  });

  describe.each([
    [
      'with restore points',
      (log: string) => createRestoreEngine(undefined, 1, { [log.replace('/project/', '')]: 'new' }),
    ],
    [
      'without',
      (log: string) => createFakeModule({ callMain: (_args, fs) => (fs.writeFile(log, 'new'), 0) }),
    ],
  ])('finds the log of TeX, %s', (_name, make) => {
    it.each([
      ['texput.log', ['gone.tex']],
      ['out/main.log', ['-output-directory=out', 'main.tex']],
      ['out/main.log', ['--output-directory', './out/', 'main.tex']],
      ['out/main.log', ['-output-directory=/project/out', 'main.tex']],
      ['out/paper.log', ['-output-directory=out', '-jobname', 'paper', 'main.tex']],
      ['out/texput.log', ['-output-directory=out', 'gone.tex']],
    ])('%s of %j', async (path, args) => {
      globalThis.__texliveFakeFactory = async () => make(`/project/${path}`);
      const { host, meta } = hostFor(tdsMap());
      const worker = new WorkerImpl();
      await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);
      const files = [
        { path: 'main.tex', content: 'doc' },
        { path: 'out/keep', content: '' },
        // Not the ones that the caller has from before.
        { path: 'main.log', content: 'old' },
        { path, content: 'old' },
      ];
      expect((await worker.run({ args, files })).log).toBe('new');
    });
  });

  it('returns an input the engine rewrote', async () => {
    installEngine({
      callMain: (_args, fs) => {
        fs.writeFile('/project/main.tex', 'REWRITTEN');
        fs.writeFile('/project/main.log', 'ok');
        fs.writeFile('/project/main.pdf', 'PDF');
        return 0;
      },
    });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    const result = await worker.run({
      args: ['main.tex'],
      files: [{ path: 'main.tex', content: 'doc' }],
    });

    expect(dec(result.outputs.get('main.tex'))).toBe('REWRITTEN');
  });

  it('refuses a file input that escapes /project', async () => {
    installEngine({ callMain: producesPdf });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    await expect(
      worker.run({
        args: ['main.tex'],
        files: [{ path: '../../texmf-dist/web2c/pdftex/pdflatex.fmt', content: 'EVIL' }],
      }),
    ).rejects.toThrow(/escaping path/);
  });

  it('refuses a cwd outside /project', async () => {
    installEngine({ callMain: producesPdf });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    // The engine writes its outputs relative to the cwd, and everything under
    // it comes back to the caller.
    await expect(worker.run({ args: ['main.tex'], cwd: '/texmf-dist', files: [] })).rejects.toThrow(
      /cwd outside \/project/,
    );
    await expect(
      worker.run({ args: ['main.tex'], cwd: '/project/../texmf-dist', files: [] }),
    ).rejects.toThrow(/cwd outside \/project/);
  });

  it('fails fast, and by name, when the engine has no format', async () => {
    installEngine({ callMain: producesPdf });
    const tds = new Map([['tex/latex/base/article.cls', enc('CLASS')]]);
    const { host, meta } = hostFor(tds);
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    // Without this the engine reaches for mktexfmt, which needs fork(2).
    await expect(
      worker.run({ args: ['main.tex'], files: [{ path: 'main.tex', content: 'doc' }] }),
    ).rejects.toThrow(/no LaTeX format for pdflatex/);
  });

  it('lets a caller select their own format (-ini builds one)', async () => {
    installEngine({ callMain: producesPdf });
    const tds = new Map([['tex/latex/base/article.cls', enc('CLASS')]]);
    const { host, meta } = hostFor(tds);
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);

    const result = await worker.run({ args: ['-ini', 'main.tex'], files: [] });
    expect(result.exitCode).toBe(0);
  });
});

describe('worker: an engine that has to be replaced', () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  /** Whether nothing holds the engine any more. */
  const isGone = async (engine: WeakRef<object>) => {
    for (let i = 0; i < 10 && engine.deref(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      gc();
    }
    return engine.deref() === undefined;
  };

  async function replace(log: string, between?: (worker: WorkerImpl) => Promise<void>) {
    const engines: WeakRef<object>[] = [];
    let gone: boolean | null = null;
    globalThis.__texliveFakeFactory = async () => {
      if (engines.length > 0) gone = await isGone(engines[0]!);
      const engine = createRestoreEngine(undefined, 1, { 'main.log': log });
      engines.push(new WeakRef(engine));
      return engine;
    };
    const tds = tdsMap({ 'tex/latex/late/late.sty': 'late' });
    const { host, meta } = hostFor(tds);
    host.list = async () => [...tds.keys()].filter((path) => !path.endsWith('late.sty'));
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);
    // The ! is an error, and the log says which.
    const run = { args: ['main.tex'], files: [{ path: 'main.tex', content: 'text!' }] };
    await worker.run(run);
    if (between) {
      await between(worker);
      await worker.run(run);
    }
    expect(engines).toHaveLength(2);
    return gone;
  }

  it('is gone before the next one is made, after new files', async () => {
    const add = (worker: WorkerImpl) => worker.addFiles([{ path: 'tex/x.sty', content: 'x' }]);
    expect(await replace('! error', add)).toBe(true);
  });

  it('is gone before the next one is made, for a package that was missing', async () => {
    expect(await replace("! LaTeX Error: File `late.sty' not found.")).toBe(true);
  });
});

describe('worker: what an engine prints', () => {
  it('is reported while it works, a few times a second', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    globalThis.__texliveFakeFactory = async (options) => {
      const { print } = options as { print: (line: string) => void };
      return createFakeModule({
        callMain: (args, fs) => {
          for (const [line, ms] of [
            ['one', 30],
            ['two', 80],
            ['three', 10],
            ['four', 100],
          ] as const) {
            now += ms;
            print(line);
          }
          return producesPdf(args, fs);
        },
      });
    };
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'pdflatex', config: { enginePath }, backendMeta: meta }, host);
    const seen: string[] = [];
    const run = { args: ['main.tex'], files: [{ path: 'main.tex', content: 'x' }] };
    const result = await worker.run(run, undefined, ({ output }) => void seen.push(output));
    expect(seen).toEqual(['one\ntwo\n', 'three\nfour\n']);
    expect(result.stdout).toBe('one\ntwo\nthree\nfour\n');
  });

  it('names what bibtexu misses, which ends without a word', async () => {
    installEngine({ callMain: () => 3 });
    const { host, meta } = hostFor(tdsMap());
    const worker = new WorkerImpl();
    await worker.init({ engineId: 'bibtexu', config: { enginePath }, backendMeta: meta }, host);
    const result = await worker.run({ args: ['main.aux'], files: [] });
    expect(result.stderr).toContain('icuDataUrl');
  });
});

describe('worker: two sources with the same file', () => {
  it('takes it from the first one, as the README says', async () => {
    let seen: string | undefined;
    installEngine({
      callMain: (args, fs) => {
        seen = dec(fs.readFile('/texmf-dist/tex/latex/base/article.cls'));
        return producesPdf(args, fs);
      },
    });
    const trees = [
      tdsMap({ 'tex/latex/base/article.cls': 'NEW' }),
      tdsMap({ 'tex/latex/base/article.cls': 'OLD' }),
    ];
    const hosts = trees.map((tree) => hostFor(tree));
    const host: BackendHost = {
      read: (i, path) => hosts[i]!.host.read(0, path),
      exists: (i, path) => hosts[i]!.host.exists(0, path),
      list: (i, path) => hosts[i]!.host.list(0, path),
      init: async () => {},
      dispose: async () => {},
    };
    const worker = new WorkerImpl();
    await worker.init(
      {
        engineId: 'pdflatex',
        config: { enginePath },
        backendMeta: hosts.flatMap(({ meta }) => meta),
      },
      host,
    );
    await worker.run({ args: ['main.tex'], files: [{ path: 'main.tex', content: 'doc' }] });
    expect(seen).toBe('NEW');
  });
});

describe('worker: lazy fetch for helper tools', () => {
  it("resolves a missing .bst out of bibtexu's own .blg and retries", async () => {
    let call = 0;
    installEngine({
      callMain: (_args, fs) => {
        call++;
        if (call === 1) {
          // bibtexu writes a .blg, not a .log — reading the wrong file is why
          // the on-miss retry never fired for the helper tools.
          fs.writeFile('/project/main.blg', "I couldn't open style file plainnat.bst\n");
          return 1;
        }
        fs.writeFile('/project/main.blg', 'ok\n');
        fs.writeFile('/project/main.bbl', 'BBL');
        return 0;
      },
    });
    const tds = tdsMap({ 'bibtex/bst/plainnat/plainnat.bst': 'BST BYTES' });
    // The style is in the backend but not in the drained tree: drop it from
    // list() so only the on-miss path can find it.
    const { host, meta } = hostFor(tds);
    const listed = [...tds.keys()].filter((p) => p !== 'bibtex/bst/plainnat/plainnat.bst');
    host.list = async () => listed;

    const worker = new WorkerImpl();
    await worker.init({ engineId: 'bibtexu', config: { enginePath }, backendMeta: meta }, host);
    const result = await worker.run({
      args: ['main.aux'],
      files: [{ path: 'main.aux', content: '\\bibstyle{plainnat}' }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.lazyFetchRetries).toBe(1);
    expect(dec(result.outputs.get('main.bbl'))).toBe('BBL');
  });
});
