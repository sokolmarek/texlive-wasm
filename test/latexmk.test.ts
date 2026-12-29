import { describe, expect, it } from 'vitest';
import { latexmk, type LatexmkState } from '../src/latexmk';
import type { EngineHandle, EngineId, FileInput, RunOptions, RunResult } from '../src/core/types';

const enc = (s: string) => new TextEncoder().encode(s);

interface Call {
  n: number;
  args: string[];
  files: Map<string, string>;
}

/**
 * Scripted fake engine handle. `script` receives the per-handle invocation
 * count (1-based) plus argv/files and returns the outputs + exit code —
 * mimicking the real worker, whose /project holds exactly `opts.files`.
 */
function fakeHandle(
  id: EngineId,
  script: (call: Call) => { exitCode?: number; outputs?: Record<string, string> },
): EngineHandle & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    id,
    config: {},
    calls,
    async run(options: RunOptions): Promise<RunResult> {
      const files = new Map<string, string>();
      for (const f of options.files ?? []) {
        files.set(
          f.path,
          typeof f.content === 'string' ? f.content : new TextDecoder().decode(f.content),
        );
      }
      const call: Call = { n: calls.length + 1, args: options.args, files };
      calls.push(call);
      const r = script(call);
      const outputs = new Map<string, Uint8Array>();
      for (const [path, content] of Object.entries(r.outputs ?? {})) {
        outputs.set(path, enc(content));
      }
      return {
        exitCode: r.exitCode ?? 0,
        stdout: '',
        stderr: '',
        outputs,
        log: r.outputs?.['main.log'] ?? '',
        durationMs: 1,
      };
    },
    addFiles: async () => {},
    async dispose() {},
    isReady: () => true,
  };
}

describe('latexmk multi-pass orchestration', () => {
  it('feeds pass-1 state (sources + aux + bbl) into bibtex and pass 2', async () => {
    const tex = fakeHandle('pdflatex', ({ n, files }) => {
      if (n === 1) {
        expect(files.has('main.tex')).toBe(true);
        return { outputs: { 'main.aux': '\\citation{knuth}', 'main.log': 'ok', 'main.pdf': 'P1' } };
      }
      // Pass 2 must see the original source AND the bibtex-produced .bbl —
      // the worker wipes /project on every run, so latexmk re-materializes.
      expect(files.get('main.tex')).toContain('\\bibliography{refs}');
      expect(files.get('main.bbl')).toBe('BBL CONTENT');
      expect(files.get('refs.bib')).toContain('@book');
      return { outputs: { 'main.aux': '\\citation{knuth}', 'main.log': 'ok', 'main.pdf': 'P2' } };
    });
    const bibtex = fakeHandle('bibtexu', ({ files }) => {
      // bibtexu runs in its own worker: it needs the aux and the .bib.
      expect(files.get('main.aux')).toBe('\\citation{knuth}');
      expect(files.has('refs.bib')).toBe(true);
      // Exit 1 = warnings — routine, must not abort the pipeline.
      return { exitCode: 1, outputs: { 'main.bbl': 'BBL CONTENT' } };
    });

    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [
        { path: 'main.tex', content: '\\documentclass{article}\\bibliography{refs}' },
        { path: 'refs.bib', content: '@book{knuth, title={TAOCP}}' },
      ],
      handles: { tex, bibtex },
    });

    expect(bibtex.calls).toHaveLength(1);
    expect(tex.calls.length).toBeGreaterThanOrEqual(2);
    expect(result.success).toBe(true);
    expect(new TextDecoder().decode(result.pdf!)).toBe('P2');
  });

  it('aborts and reports failure when bibtex exits with a real error (>= 2)', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      outputs: { 'main.aux': 'A', 'main.log': '', 'main.pdf': 'P' },
    }));
    const bibtex = fakeHandle('bibtexu', () => ({ exitCode: 2 }));

    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: '\\bibliography{refs}' }],
      handles: { tex, bibtex },
    });

    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(2);
    expect(tex.calls).toHaveLength(1);
  });

  it('rerun: false forces a single pass', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      outputs: {
        'main.aux': 'changing',
        'main.log': 'Rerun to get cross-references right',
        'main.pdf': 'P',
      },
    }));
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: 'no bib here' }],
      rerun: false,
      handles: { tex },
    });
    expect(tex.calls).toHaveLength(1);
    expect(result.passes).toBe(1);
    expect(result.success).toBe(true);
  });

  it("default rerun mode is 'auto': loops until the aux stabilizes", async () => {
    const tex = fakeHandle('pdflatex', ({ n }) => ({
      outputs: {
        'main.aux': n === 1 ? 'first' : 'stable',
        'main.log': n === 1 ? 'Rerun to get cross-references right' : 'clean',
        'main.pdf': `P${n}`,
      },
    }));
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: 'plain doc' }],
      handles: { tex },
    });
    // pass1 (aux=first, rerun requested) -> pass2 (aux=stable) -> pass3 (aux
    // stable vs pass2, clean log) -> stop.
    expect(result.passes).toBe(3);
    expect(result.success).toBe(true);
  });

  it('keys outputs by basename when mainTex sits in a subdirectory', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      // TeX writes into the cwd under the jobname — basename, not sub/main.pdf.
      outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.pdf': 'SUBDIR PDF' },
    }));
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'sub/main.tex',
      files: [{ path: 'sub/main.tex', content: 'doc' }],
      handles: { tex },
    });
    expect(result.success).toBe(true);
    expect(new TextDecoder().decode(result.pdf!)).toBe('SUBDIR PDF');
  });

  it('detects bibtex markers inside Uint8Array file contents', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.pdf': 'P' },
    }));
    const bibtex = fakeHandle('bibtexu', () => ({ outputs: { 'main.bbl': 'B' } }));
    await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: enc('\\bibliography{refs}') }],
      handles: { tex, bibtex },
    });
    expect(bibtex.calls).toHaveLength(1);
  });

  it('does not auto-run bibtexu for biblatex/biber-only documents', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.pdf': 'P' },
    }));
    const bibtex = fakeHandle('bibtexu', () => ({}));
    await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: '\\addbibresource{refs.bib}\\printbibliography' }],
      handles: { tex, bibtex },
    });
    expect(bibtex.calls).toHaveLength(0);
  });

  it('auto-runs bibtexu for biblatex backend=bibtex documents', async () => {
    const tex = fakeHandle('pdflatex', ({ n }) => ({
      outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.pdf': `P${n}` },
    }));
    const bibtex = fakeHandle('bibtexu', () => ({ outputs: { 'main.bbl': 'B' } }));
    await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [
        {
          path: 'main.tex',
          content:
            '\\usepackage[style=authoryear,\n  backend=bibtex]{biblatex}\n' +
            '\\addbibresource{refs.bib}\\printbibliography',
        },
      ],
      handles: { tex, bibtex },
    });
    expect(bibtex.calls).toHaveLength(1);
    // Not with --wolfgang: that sets lower limits than texmf.cnf.
    expect(bibtex.calls[0]!.args).toEqual(['main.aux']);
  });

  it('leaves biber-backend docs alone even when \\bibliography is used as an alias', async () => {
    const tex = fakeHandle('pdflatex', () => ({
      outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.pdf': 'P' },
    }));
    const bibtex = fakeHandle('bibtexu', () => ({}));
    await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [
        {
          path: 'main.tex',
          // biblatex treats \bibliography{...} as an \addbibresource alias —
          // the classic marker must not trigger bibtexu on a biber-backend doc.
          content: '\\usepackage[backend=biber]{biblatex}\\bibliography{refs}\\printbibliography',
        },
      ],
      biber: false, // isolate the bibtex-detection assertion
      handles: { tex, bibtex },
    });
    expect(bibtex.calls).toHaveLength(0);
  });

  it('auto-runs biber for default-backend biblatex docs when the .bcf appears', async () => {
    const tex = fakeHandle('pdflatex', ({ n, files }) => {
      if (n > 1) expect(files.get('main.bbl')).toBe('BBL FROM BIBER');
      return {
        outputs: {
          'main.aux': 'A',
          'main.bcf': 'BCF CONTENT', // stable across passes → biber runs once
          'main.log': 'clean',
          'main.pdf': `P${n}`,
        },
      };
    });
    const biber = fakeHandle('biber', ({ args, files }) => {
      // Wrapper argv: perl runs the bundled script, then --noconf + jobname.
      expect(args).toEqual(['/biber/bin/biber', '--noconf', 'main']);
      expect(files.get('main.bcf')).toBe('BCF CONTENT');
      return { outputs: { 'main.bbl': 'BBL FROM BIBER' } };
    });
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [
        {
          path: 'main.tex',
          content:
            '\\usepackage[style=authoryear]{biblatex}\\addbibresource{r.bib}\\printbibliography',
        },
      ],
      handles: { tex, biber },
    });
    expect(biber.calls).toHaveLength(1);
    expect(result.success).toBe(true);
    expect(result.passes).toBeGreaterThanOrEqual(2);
  });

  it('reruns biber when the .bcf changes and aborts on hard errors (>=2)', async () => {
    const tex = fakeHandle('pdflatex', ({ n }) => ({
      outputs: {
        'main.aux': 'A',
        'main.bcf': `BCF v${n}`, // changes each pass → biber follows until cap
        'main.log': 'clean',
        'main.pdf': `P${n}`,
      },
    }));
    const biber = fakeHandle('biber', ({ n }) =>
      n === 1 ? { outputs: { 'main.bbl': 'B1' } } : { exitCode: 2 },
    );
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: '\\usepackage{biblatex}\\printbibliography' }],
      handles: { tex, biber },
    });
    expect(biber.calls.length).toBeGreaterThanOrEqual(2);
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(2);
  });

  it('xelatex: holds the .xdv and finalizes via xdvipdfmx with the full file set', async () => {
    const tex = fakeHandle('xelatex', ({ args }) => {
      // The wrapper must pass --no-pdf (WASM xetex cannot popen xdvipdfmx).
      expect(args).toContain('--no-pdf');
      return { outputs: { 'main.aux': 'A', 'main.log': 'clean', 'main.xdv': 'XDV BYTES' } };
    });
    const xdvipdfmx = fakeHandle('xdvipdfmx', ({ files }) => {
      expect(files.get('main.xdv')).toBe('XDV BYTES');
      return { outputs: { 'main.pdf': 'FINAL PDF' } };
    });
    const result = await latexmk({
      engine: 'xelatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: 'doc' }],
      handles: { tex, xdvipdfmx },
    });
    expect(result.success).toBe(true);
    expect(new TextDecoder().decode(result.pdf!)).toBe('FINAL PDF');
    expect(xdvipdfmx.calls).toHaveLength(1);
  });

  it('fails the compile when makeindex fails, instead of shipping a stale index', async () => {
    const tex = fakeHandle('pdflatex', ({ n }) => ({
      outputs: {
        'main.aux': 'A',
        'main.log': 'clean',
        'main.idx': 'IDX',
        // A PDF exists — it just has the wrong (missing) index in it.
        'main.pdf': `P${n}`,
      },
    }));
    // makeindex exits non-zero on a real error (bad style file, unreadable .idx).
    const makeindex = fakeHandle('makeindex', () => ({ exitCode: 1 }));

    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: '\\makeindex\\printindex' }],
      handles: { tex, makeindex },
    });

    expect(makeindex.calls).toHaveLength(1);
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it('gives the log of a run that did not find the main file', async () => {
    const outputs = { 'texput.log': '! Emergency stop.' };
    const tex = fakeHandle('pdflatex', () => ({ exitCode: 1, outputs }));
    const r = await latexmk({
      engine: 'pdflatex',
      mainTex: 'gone.tex',
      files: [],
      handles: { tex },
    });
    expect([r.success, r.log]).toEqual([false, '! Emergency stop.']);
  });

  it('runs makeindex when the .idx appears and feeds the .ind back in', async () => {
    const tex = fakeHandle('pdflatex', ({ n, files }) => {
      if (n > 1) expect(files.get('main.ind')).toBe('IND');
      return {
        outputs: {
          'main.aux': 'A',
          'main.log': 'clean',
          'main.idx': 'IDX',
          'main.pdf': `P${n}`,
        },
      };
    });
    const makeindex = fakeHandle('makeindex', ({ files }) => {
      expect(files.get('main.idx')).toBe('IDX');
      return { outputs: { 'main.ind': 'IND' } };
    });
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: [{ path: 'main.tex', content: '\\makeindex\\printindex' }],
      handles: { tex, makeindex },
    });
    expect(makeindex.calls).toHaveLength(1); // .idx unchanged on pass 2 → no rerun
    expect(result.success).toBe(true);
    expect(result.passes).toBeGreaterThanOrEqual(2);
  });

  describe('with the state of the last compile', () => {
    const source = (text: string, bib = '@book{a}', extra: FileInput[] = []): FileInput[] => [
      { path: 'main.tex', content: `${text}\\include{one}\\bibliography{refs}\\printindex` },
      { path: 'refs.bib', content: bib },
      ...extra,
    ];
    /** An engine whose .aux and .idx follow from the text, as with the real one. */
    const setup = () => {
      const tex = fakeHandle('pdflatex', ({ files }) => {
        const text = files.get('main.tex')!;
        const of = (mark: string) => (text.match(new RegExp(`${mark}\\w+`, 'g')) ?? []).join();
        return {
          outputs: {
            'main.aux': `\\citation{${of('c')}}\n\\bibdata{refs}\n\\bibcite{${files.get('main.bbl')}}`,
            'one.aux': `labels ${of('l')}`,
            'main.idx': of('i'),
            'main.log': 'clean',
            'main.pdf': `${text} ${files.get('main.bbl')} ${files.get('main.ind')}`,
          },
        };
      });
      const bibtex = fakeHandle('bibtexu', ({ files }) => ({
        outputs: {
          'main.bbl': `${files.get('refs.bib')} ${files.get('main.aux')!.split('\n')[0]}`,
        },
      }));
      const makeindex = fakeHandle('makeindex', ({ files }) => ({
        outputs: { 'main.ind': `IND ${files.get('main.idx')}` },
      }));
      const handles = { tex, bibtex, makeindex };
      const calls = () => [tex, bibtex, makeindex].map((h) => h.calls.splice(0).length);
      const compile = async (files: FileInput[], previous?: LatexmkState) => {
        const r = await latexmk({
          engine: 'pdflatex',
          mainTex: 'main.tex',
          files,
          handles,
          ...(previous ? { previous } : {}),
        });
        expect(r.success).toBe(true);
        return { ...r, calls: calls() };
      };
      return { compile };
    };

    it('an edit of the text takes one pass, with the same document', async () => {
      const { compile } = setup();
      const first = await compile(source('text ca la ia '));
      expect(first.calls).toEqual([3, 1, 1]);
      const edited = source('other text ca la ia ');
      const second = await compile(edited, first.state);
      expect(second.calls).toEqual([1, 0, 0]);
      const whole = await compile(edited);
      expect(second.pdf).toEqual(whole.pdf);
      expect(second.state).toEqual(whole.state);
    });

    it.each([
      ['a label in a chapter', source('text ca lb ia '), [2, 0, 0]],
      ['a citation', source('text cb la ia '), [3, 1, 0]],
      ['an entry of the bibliography', source('text ca la ia ', '@book{b}'), [3, 1, 0]],
      ['the index', source('text ca la ib '), [2, 0, 1]],
    ])('%s is made again', async (_name, edited, calls) => {
      const { compile } = setup();
      const { state } = await compile(source('text ca la ia '));
      const second = await compile(edited, state);
      expect(second.calls).toEqual(calls);
      expect(second.pdf).toEqual((await compile(edited)).pdf);
    });

    it('says nothing about another document', async () => {
      const { compile } = setup();
      const { state } = await compile(source('text ca la ia '));
      const second = await compile(source('text ca la ia '), { ...state!, mainTex: 'other.tex' });
      expect(second.calls).toEqual([3, 1, 1]);
    });
  });

  describe('haltOnError: false', () => {
    const files = [{ path: 'main.tex', content: '\\printindex' }];
    const pages = { 'main.aux': 'A', 'main.idx': 'I', 'main.log': '! error', 'main.pdf': 'P' };

    it('finishes a document with errors, and does not call it a success', async () => {
      const tex = fakeHandle('pdflatex', () => ({ exitCode: 1, outputs: pages }));
      const makeindex = fakeHandle('makeindex', () => ({ outputs: { 'main.ind': 'IND' } }));
      const handles = { tex, makeindex };
      const options = { engine: 'pdflatex', mainTex: 'main.tex', files, handles } as const;
      const r = await latexmk({ ...options, haltOnError: false });
      expect(tex.calls.map((c) => c.args.includes('--halt-on-error'))).toEqual([false, false]);
      expect(tex.calls[1]!.files.get('main.ind')).toBe('IND');
      expect([r.success, r.exitCode, r.state]).toEqual([false, 1, undefined]);
      expect(r.pdf).toEqual(enc('P'));
      tex.calls.length = 0;
      await latexmk(options);
      expect(tex.calls).toHaveLength(1);
    });

    it('gives up without any page, and remembers the error of a tool', async () => {
      const none = fakeHandle('pdflatex', () => ({ exitCode: 1, outputs: { 'main.log': '!' } }));
      const options = {
        engine: 'pdflatex',
        mainTex: 'main.tex',
        files,
        haltOnError: false,
      } as const;
      await latexmk({ ...options, handles: { tex: none } });
      expect(none.calls).toHaveLength(1);
      const tex = fakeHandle('pdflatex', () => ({ outputs: pages }));
      const makeindex = fakeHandle('makeindex', () => ({ exitCode: 2 }));
      const r = await latexmk({ ...options, handles: { tex, makeindex } });
      expect([r.success, r.exitCode]).toEqual([false, 2]);
    });
  });
});
