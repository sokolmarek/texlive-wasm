/**
 * latexmk() with the state of the last compile, or in a folder that still has the
 * generated files: the document has to be the one that a compile from the start gives.
 */
import { describe, expect, it } from 'vitest';
import { latexmk, type LatexmkOptions, type LatexmkState } from '../src/latexmk';
import { smallLatex } from './small-latex';

type Folder = Record<string, string>;
type Options = Partial<LatexmkOptions>;

const text = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : null);

function setup() {
  const { handles, ran } = smallLatex();
  return async (folder: Folder, previous?: LatexmkState, options: Options = {}) => {
    const result = await latexmk({
      engine: 'pdflatex',
      mainTex: 'main.tex',
      files: Object.entries(folder).map(([path, content]) => ({ path, content })),
      handles,
      ...(previous ? { previous } : {}),
      ...options,
    });
    return { ...result, pdf: text(result.pdf), ran: ran() };
  };
}

/** Compiles one folder after the other, each with the state of the one before. */
async function follow(folders: Folder[], options: Options = {}) {
  const compile = setup();
  const runs: string[] = [];
  let state: LatexmkState | undefined;
  for (const folder of folders) {
    const result = await compile(folder, state, options);
    const whole = await compile(folder, undefined, options);
    expect(result.pdf).toBe(whole.pdf);
    expect(result.success).toBe(whole.success);
    runs.push(result.ran);
    state = result.state ?? state;
  }
  return runs;
}

const chapters = { 'one.tex': '1 \\cite{a}\\cite{c}', 'two.tex': '2 \\cite{b}' };
const book = (more: string, folder: Folder = {}): Folder => ({
  'main.tex': `${more}\\bibliography{refs}`,
  'refs.bib': 'library',
  ...chapters,
  ...folder,
});

describe('the bibliography is made again', () => {
  const both = book('\\include{one}\\include{two}');

  it('when a chapter is taken out', async () => {
    const runs = await follow([both, book('\\include{one}'), book('more \\include{one}')]);
    expect(runs.slice(1)).toEqual(['tex bibtex tex tex', 'tex']);
  });

  it('when two chapters change places', async () => {
    const runs = await follow([both, book('\\include{two}\\include{one}')]);
    expect(runs[1]).toBe('tex bibtex tex tex');
  });

  it('when a citation moves to the chapter after it', async () => {
    const order = '\\include{two}\\include{one}';
    const moved = { 'one.tex': '1 \\cite{a}', 'two.tex': '2 \\cite{c}\\cite{b}' };
    const runs = await follow([book(order), book(order, moved)]);
    expect(runs[1]).toBe('tex bibtex tex tex');
  });

  it.each([
    ['BibTeX', '\\bibliography{refs}', 'bibtex'],
    ['biber', '\\usepackage{biblatex}', 'biber'],
  ])('when the document writes another .bib file, for %s', async (_name, how, tool) => {
    const main = (title: string) => ({
      'main.tex': `\\begin{filecontents}[overwrite]{refs.bib}\n${title}\n\\end{filecontents}\n\\cite{a}${how}`,
    });
    const runs = await follow([main('old'), main('new')]);
    expect(runs[1]).toBe(`tex ${tool} tex`);
  });

  it('when only a letter that is no UTF-8 changed', async () => {
    const compile = setup();
    const { 'refs.bib': _, ...folder } = both;
    const files = Object.entries(folder).map(([path, content]) => ({ path, content }));
    const bib = (letter: number) => ({ path: 'refs.bib', content: new Uint8Array([letter]) });
    const { state } = await compile({}, undefined, { files: [...files, bib(0xe8)] });
    const second = await compile({}, state, { files: [...files, bib(0xe9)] });
    expect(second.ran).toBe('tex bibtex tex');
  });
});

describe('a folder that has all the generated files', () => {
  it('compiles as often as wanted, and sees each edit', async () => {
    const compile = setup();
    const main = (word: string) =>
      `${word}\\list{toc}\\include{one}\\makeindex\\index{b}\\index{a}\\printindex`;
    let folder = book(main('one'));
    for (const edit of [{}, {}, { 'refs.bib': 'new library' }, book(main('two')), {}, {}]) {
      folder = { ...folder, ...edit };
      const sources = Object.entries(folder).filter(([path]) => /\.(?:tex|bib)$/.test(path));
      const whole = await compile(Object.fromEntries(sources));
      const result = await compile(folder);
      expect(result).toMatchObject({ success: true, pdf: whole.pdf });
      expect(result.log).not.toBe('');
      for (const [path, bytes] of result.state!.files) folder[path] = text(bytes)!;
      folder = { ...folder, 'main.pdf': result.pdf!, 'main.log': result.log };
    }
  });
});
