/**
 * LaTeX, BibTeX, biber and makeindex in a few lines, for what latexmk() has to get
 * right: which files one run writes and a later one reads. As with the real ones, a
 * generated file that came out as it went in is not returned, but the PDF and the log
 * always are.
 *
 * It knows \include, \input, \cite, \index and filecontents. \entry{x} is a line for the
 * lists, and \list{toc} is where main.toc is printed. A macro is called \mSomething, and
 * \def\mSomething makes it known. {natbib} stops at what another \bibliographystyle left.
 */
import type { EngineHandle, EngineId, RunOptions } from '../src/core/types';

type Texts = Map<string, string>;

const enc = (text: string) => new TextEncoder().encode(text);

function handle(id: EngineId, run: (files: Texts, write: Texts) => number): EngineHandle {
  return {
    id,
    config: {},
    async run(options: RunOptions) {
      const files: Texts = new Map();
      for (const { path, content } of options.files ?? []) {
        files.set(path, typeof content === 'string' ? content : new TextDecoder().decode(content));
      }
      const wrote: Texts = new Map();
      const exitCode = run(files, wrote);
      const outputs = new Map<string, Uint8Array>();
      for (const [path, text] of wrote) {
        if (/\.(?:pdf|log)$/.test(path) || files.get(path) !== text) outputs.set(path, enc(text));
      }
      const log = wrote.get('main.log') ?? '';
      return { exitCode, stdout: '', stderr: '', outputs, log, durationMs: 1 };
    },
    addFiles: async () => {},
    dispose: async () => {},
    isReady: () => true,
  };
}

/** What stands in the braces after each \command. */
const all = (text: string, command: string): string[] =>
  [...text.matchAll(new RegExp(`\\\\${command}\\{([^}]*)\\}`, 'g'))].map((m) => m[1]!);

const FILECONTENTS =
  /\\begin\{filecontents\}(\[overwrite\])?\{([^}]*)\}\n([^]*?)\\end\{filecontents\}\n/g;

function typeset(files: Texts, wrote: Texts): number {
  const read = (path: string) => wrote.get(path) ?? files.get(path) ?? `(no ${path})`;
  const main = read('main.tex').replace(FILECONTENTS, (_, overwrite, name: string, text) => {
    const path = name.replace('\\jobname', 'main').replace(/^\w+$/, '$&.tex');
    if (overwrite || !files.has(path)) wrote.set(path, text);
    return '';
  });
  const toAux = (text: string) => [
    ...all(text, 'cite').map((key) => `\\citation{${key}}`),
    ...all(text, 'entry').map((entry) => `\\@writefile{toc}{${entry}}`),
  ];
  const natbib = main.includes('{natbib}');
  if (natbib && read('main.aux').includes('\\natcite{plain ')) {
    wrote.set('main.log', '! Package natbib Error: Bibliography not compatible');
    return 1;
  }
  const aux = [
    `\\${natbib ? 'nat' : 'bib'}cite{${all(read('main.bbl'), 'bibitem')}}`,
    ...all(main, 'bibliographystyle').map((style) => `\\bibstyle{${style}}`),
    ...toAux(main),
  ];
  const body = main
    .replace(/\\input\{(.*?)\}/g, (_, path) => read(path))
    .replace(/\\include\{(.*?)\}/g, (_, chapter) => {
      const text = read(`${chapter}.tex`);
      wrote.set(`${chapter}.aux`, toAux(text).join('\n'));
      aux.push(`\\@input{${chapter}.aux}`);
      return text;
    });
  const lists = all(main, 'list').map((list) => `main.${list}`);
  const pages = [body, ...lists.map(read), read('main.bbl'), read('main.ind')].join('\n');
  const unknown = (pages.match(/\\m[A-Z]\w*/g) ?? []).find((m) => !main.includes(`\\def${m}`));
  if (unknown) {
    wrote.set('main.log', `! Undefined control sequence ${unknown}`);
    return 1;
  }
  for (const list of lists) wrote.set(list, all(body, 'entry').join('\n'));
  if (main.includes('\\makeindex')) wrote.set('main.idx', all(body, 'index').join('\n'));
  if (main.includes('{biblatex}')) wrote.set('main.bcf', all(body, 'cite').join('\n'));
  wrote.set('main.aux', aux.join('\n'));
  wrote.set('main.log', 'Output written on main.pdf');
  wrote.set('main.pdf', pages);
  return 0;
}

/** The citations in the order of the document, chapter by chapter. */
function cited(files: Texts, aux: string): string[] {
  const lines = files.get(aux)!.split('\n');
  return lines.flatMap((line) => {
    const [chapter] = all(line, '@input');
    return chapter ? cited(files, chapter) : all(line, 'citation');
  });
}

export function smallLatex() {
  const calls: string[] = [];
  const tool = (id: EngineId, name: string, run: (files: Texts, wrote: Texts) => number) =>
    handle(id, (files, wrote) => {
      calls.push(name);
      return run(files, wrote);
    });
  const entry = (files: Texts) => (key: string) => `\\bibitem{${key}} in ${files.get('refs.bib')}`;
  const handles = {
    tex: tool('pdflatex', 'tex', typeset),
    bibtex: tool('bibtexu', 'bibtex', (files, wrote) => {
      const [style] = all(files.get('main.aux')!, 'bibstyle');
      const keys = cited(files, 'main.aux').map((key) => (style ? `${style} ${key}` : key));
      wrote.set('main.bbl', keys.map(entry(files)).join('\n'));
      return 0;
    }),
    biber: tool('biber', 'biber', (files, wrote) => {
      wrote.set('main.bbl', files.get('main.bcf')!.split('\n').map(entry(files)).join('\n'));
      return 0;
    }),
    makeindex: tool('makeindex', 'makeindex', (files, wrote) => {
      wrote.set('main.ind', files.get('main.idx')!.split('\n').sort().join(', '));
      return 0;
    }),
  };
  /** What ran since the last question. */
  return { handles, ran: () => calls.splice(0).join(' ') };
}
