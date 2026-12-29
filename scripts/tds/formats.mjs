// What the log of a TeX run says about the format: whether it was built without an
// error, and from the LaTeX that the tree has.
//
// No side effects, so the tests can import it.

/** Where the tree has the source of the format. */
export const LATEX = 'tex/latex/base/latex.ltx';

/** The line with which LaTeX names the release that a latex.ltx makes. */
function releaseOf(latex) {
  const text = latex.toString('latin1');
  const date = /\\edef\\fmtversion\s*\{([^}]+)\}/.exec(text)?.[1];
  const patch = /\\def\\patch@level\{(-?\d+)\}/.exec(text)?.[1];
  if (!date || !patch) throw new Error(`${LATEX} names no release`);
  return `LaTeX2e <${date}>${Number(patch) > 0 ? ` patch level ${patch}` : ''}`;
}

/**
 * Whether a run had another LaTeX than the one in `latex`, the latex.ltx that comes
 * with the packages. The packages of a release do not fit the format of another one.
 * The first line in the log is about the format. A document that goes back to an older
 * LaTeX adds one of its own.
 */
export function releaseProblems(log, latex) {
  const release = releaseOf(latex);
  const name = log.match(/^LaTeX2e <.*$/m)?.[0].trim();
  if (!name) return ['the log names no release of LaTeX'];
  if (/develop|pre-release/.test(name)) return [`a development version: ${name}`];
  return name === release ? [] : [`the format is ${name}, but the packages are ${release}`];
}

/** All that is wrong with a format, from the log of its building. */
export function formatProblems(log, latex) {
  if (!log) return ['no log'];
  const problems = releaseProblems(log, latex);
  const error = log.match(/^! .*$/m);
  if (error) problems.push(`TeX error in the log: ${error[0].trim()}`);
  if (log.includes('Emergency stop')) problems.push('Emergency stop in the log');
  if (log.includes('Fatal error occurred')) problems.push('fatal error in the log');
  return problems;
}

/** Where a bundle has the format of an engine. */
export const FORMATS = {
  pdflatex: 'web2c/pdftex/pdflatex.fmt',
  xelatex: 'web2c/xetex/xelatex.fmt',
  lualatex: 'web2c/luatex/lualatex.fmt',
};

/**
 * The log of an engine that only starts and stops. `create` makes the engine, and `files`
 * are those of a bundle by path. A format is a dump of memory, so nothing but a run tells
 * what is in it.
 */
export async function logOfStart(create, engine, files) {
  const lines = [];
  const { FS, callMain } = await create({
    noInitialRun: true,
    thisProgram: `/bin/${engine}`,
    print: (line) => lines.push(line),
    printErr: (line) => lines.push(line),
  });
  const T = '/texmf-dist';
  const write = (path, body) => {
    for (let end = path.indexOf('/', 1); end > 0; end = path.indexOf('/', end + 1)) {
      try {
        FS.mkdir(path.slice(0, end));
      } catch {
        // It is there.
      }
    }
    FS.writeFile(path, body);
  };
  for (const [path, body] of files) {
    // Most of a bundle, and nothing is typeset.
    if (!path.startsWith('fonts/')) write(`${T}/${path}`, body);
  }
  write(`/bin/${engine}`, new Uint8Array());
  // luaotfload stops when it has no folder for its cache.
  write('/tmp/texmf-var/empty', new Uint8Array());
  write('/project/main.tex', '\\csname @@end\\endcsname\n');
  FS.chdir('/project');
  let code;
  try {
    code = callMain([
      '-interaction=nonstopmode',
      ...(engine === 'xelatex' ? ['-no-pdf'] : []),
      `-fmt=${T}/${FORMATS[engine]}`,
      ...Object.entries({
        TEXMFCNF: `${T}/web2c`,
        TEXMF: T,
        TEXMFDIST: T,
        TEXMFVAR: '/tmp/texmf-var',
        TEXMFCACHE: '/tmp/texmf-var',
        TEXINPUTS: `.;${T}/tex//`,
        LUAINPUTS: `${T}/tex//;${T}/scripts//`,
      }).map(([key, value]) => `-cnf-line=${key}=${value}`),
      'main.tex',
    ]);
  } catch (error) {
    code = error?.status ?? String(error);
  }
  if (code !== 0) throw new Error(`${engine} stops with ${code}: ${lines.slice(-3).join(' | ')}`);
  return Buffer.from(FS.readFile('/project/main.log')).toString();
}
