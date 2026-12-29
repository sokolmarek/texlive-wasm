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
    // It can be stored.
    state = structuredClone(result.state) ?? state;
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

describe('what the last compile left', () => {
  const list = (kind: string, more = '') => ({ 'main.tex': `${more}\\list{${kind}}\\entry{x}` });
  const embed = (name: string, content: string, rest: string) => ({
    'main.tex': `\\begin{filecontents}{${name}}\n${content}\n\\end{filecontents}\n${rest}`,
  });

  it('saves a pass, also for a list with an ending of its own', async () => {
    expect(await follow([list('thg'), list('thg', 'more')])).toEqual(['tex tex', 'tex']);
  });

  it('is not enough for a list that is printed for the first time, or again', async () => {
    const off = (entry: string) => ({ 'main.tex': `\\entry{${entry}}` });
    const on = (entry: string) => ({ 'main.tex': `\\list{lof}\\entry{${entry}}` });
    const runs = await follow([off('x'), on('x'), off('x'), off('y'), on('y')]);
    expect(runs).toEqual(['tex tex', 'tex tex', 'tex', 'tex tex', 'tex tex']);
  });

  it.each([
    ['refs.bib', '\\cite{a}\\bibliography{refs}', 'tex bibtex tex'],
    ['\\jobname.bib', '\\cite{a}\\bibliography{main}\\input{main.bib}', 'tex bibtex tex'],
    ['part', '\\input{part.tex}', 'tex'],
    ['data.csv', '\\input{data.csv}', 'tex'],
  ])('does not hold %s, which the document writes with filecontents', async (name, rest, runs) => {
    // Without the option [overwrite], LaTeX leaves a file as it finds it.
    const all = await follow([
      embed(name, 'old', rest),
      embed(name, 'old', `more ${rest}`),
      embed(name, 'new', rest),
    ]);
    expect(all.slice(1)).toEqual(['tex', runs]);
  });

  it('does not hide a .bib file that moved from the document into the folder', async () => {
    const rest = '\\cite{a}\\bibliography{refs}';
    const moved = (bib: string) => ({ 'main.tex': rest, 'refs.bib': bib });
    const runs = await follow([embed('refs.bib', 'old', rest), moved('new'), moved('newer')]);
    expect(runs.slice(1)).toEqual(['tex bibtex tex', 'tex bibtex tex']);
  });

  const cites = book('\\cite{a}');
  const old = { 'main.bbl': '\\bibitem{a} old and wrong', 'main.thg': 'old and wrong' };

  it('counts more than an old file that lies in the folder', async () => {
    const main = (more: string) => ({
      ...cites,
      ...old,
      'main.tex': `${more}\\list{thg}\\entry{x}`,
    });
    expect(await follow([main(''), main('more')])).toEqual(['tex tex', 'tex']);
    const runs = await follow([{ ...cites, ...old }, book('more \\cite{a}', old), cites]);
    expect(runs.slice(1)).toEqual(['tex', 'tex']);
  });

  it('does not count when somebody changed a generated file since', async () => {
    const right = { 'main.bbl': '\\bibitem{a} in library' };
    for (const before of [{}, right, old]) {
      const now = { 'main.bbl': '\\bibitem{a} another one' };
      const runs = await follow([
        { ...cites, ...before },
        { ...cites, ...now },
      ]);
      expect(runs[1]).toBe('tex bibtex tex');
    }
  });

  it('does not count for a tool that is not wanted any more', async () => {
    const compile = setup();
    const folder = { ...cites, ...old };
    const { state } = await compile(folder);
    const byHand = await compile(folder, state, { bibtex: false });
    expect(byHand.pdf).toContain('old and wrong');
    const again = await compile(folder, byHand.state);
    expect(again.pdf).toBe((await compile(folder)).pdf);
  });
});

describe('a state that does not fit the document any more', () => {
  const named = (macro: string, more = '') => ({
    'main.tex': `\\def${macro}{}\\list{toc}\\entry{${macro}}${more}`,
  });

  it('is given up when TeX stops at it', async () => {
    const runs = await follow([named('\\mOld'), named('\\mNew'), named('\\mNew', 'text')]);
    expect(runs).toEqual(['tex tex', 'tex tex tex', 'tex']);
  });

  it('also when there is only one pass to go', async () => {
    const compile = setup();
    const { state } = await compile(named('\\mOld'));
    const result = await compile(named('\\mNew'), state, { rerun: false });
    expect(result).toMatchObject({ success: true, passes: 2, ran: 'tex tex' });
  });

  it('is given up when TeX stops at it in the second pass', async () => {
    const cites = (style: string, more = '') =>
      book(`${more}\\cite{a}\\bibliographystyle{${style}}`);
    const natbib = '\\usepackage{natbib}';
    const runs = await follow([
      cites('plain'),
      cites('plainnat', natbib),
      cites('plainnat', `${natbib}text`),
    ]);
    expect(runs).toEqual(['tex bibtex tex tex', 'tex bibtex tex tex bibtex tex tex', 'tex']);
  });

  it.each([
    ['a macro of its own', { 'one.tex': '\\mUnknown' }],
    ['one half written', { 'one.tex': 'text \\newpage \\left( \\mUnk' }],
    ['a file of numbers', { 'one.tex': '\\mUnknown', 'data.csv': '1,2' }],
  ])('stays when the error is %s in the text', async (_name, chapter) => {
    const compile = setup();
    const main = { 'main.tex': '\\def\\mOld{}\\list{toc}\\include{one}', 'data.csv': '1' };
    const { state } = await compile({ ...main, 'one.tex': '\\entry{\\mOld}' });
    for (let i = 0; i < 2; i++) {
      const result = await compile({ ...main, ...chapter }, state);
      // Another start would take the restore points of pdfLaTeX with it.
      expect(result).toMatchObject({ success: false, exitCode: 1, passes: 1, ran: 'tex' });
      expect(result.log).toContain('\\mUnk');
    }
    const repaired = await compile({ ...main, 'one.tex': 'text \\entry{\\mOld}' }, state);
    expect(repaired).toMatchObject({ success: true, passes: 1 });
  });

  it.each([
    ['main.tex', '\\input{macros}\\begin{document}\\mNew', ''],
    ['one.tex', 'text\n\\newcommand\\mNew{}', ''],
    ['one.tex', '\\let\\mNew=x', ''],
    ['setup.tex', '\\usepackage[\nnumbers,\n]{some}', ''],
    ['some.sty', '\\@ifundefined{x}{}{}', ''],
  ])('is given up after an error when %s defines something else', async (path, now) => {
    const compile = setup();
    const main = { 'main.tex': '\\begin{document}\\include{one}', 'one.tex': '1' };
    const { state } = await compile({ ...main, [path]: '\\begin{document}\\include{one} \\relax' });
    const result = await compile(
      { ...main, 'one.tex': '\\mUnknown', [path]: `${now}\\mUnknown` },
      state,
    );
    expect(result).toMatchObject({ success: false, ran: expect.stringMatching(/^tex tex$/) });
  });

  it('is given up together with the same files in the folder', async () => {
    const compile = setup();
    const { state: older } = await compile(named('\\mOld'));
    const { state } = await compile(named('\\mOld', '\\entry{y}'));
    const whole = await compile(named('\\mNew'));
    for (const { files } of [older!, state!]) {
      const generated = Object.fromEntries([...files].map(([path, b]) => [path, text(b)!]));
      const folder = { ...generated, ...named('\\mNew') };
      const result = await compile(folder, state);
      expect(result).toMatchObject({ success: true, pdf: whole.pdf, passes: 3 });
      // The old files still lie there, and are known now.
      expect(await compile(folder, result.state)).toMatchObject({ pdf: whole.pdf, passes: 1 });
    }
  });

  it.each([
    ['that came out the same', '\\mOld', '\\list{toc}'],
    ['of a list that was not wanted for a while', '\\mNew', ''],
  ])('is given up together with files in the folder %s', async (_name, macro, lists) => {
    const compile = setup();
    const main = (macro: string, list: string): Folder => ({
      'main.tex': `\\def${macro}{}${list}\\include{one}\\input{main.csv}\\input{other.aux}`,
      'one.tex': `\\entry{${macro}}`,
      // Of the user, whatever they are called.
      'main.csv': 'data',
      'other.aux': 'labels of another document',
    });
    const list = '\\list{toc}';
    const first = await compile(main('\\mOld', list));
    const left = Object.fromEntries([...first.state!.files].map(([path, b]) => [path, text(b)!]));
    const { state } = await compile({ ...main(macro, lists), ...left });
    expect(state!.files.has('main.toc')).toBe(false);
    const result = await compile({ ...main('\\mNew', list), ...left }, state);
    const whole = await compile(main('\\mNew', list));
    expect(result).toMatchObject({ success: true, pdf: whole.pdf });
    expect(result.pdf).toContain('data');
  });

  it('is given up together with what a tool left in the folder', async () => {
    const compile = setup();
    const { state } = await compile({ 'main.tex': 'text' });
    const folder = book('\\cite{a}', { 'main.bbl': '\\mOld' });
    const { 'main.bbl': _, ...sources } = folder;
    expect((await compile(folder, state)).pdf).toBe((await compile(sources)).pdf);
  });

  it('is not blamed for an error in a later pass', async () => {
    const compile = setup();
    const { state } = await compile(book('\\cite{a}'));
    const result = await compile(book('\\cite{a}', { 'refs.bib': '\\mUnknown' }), state);
    expect(result).toMatchObject({ success: false, ran: 'tex bibtex tex' });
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
