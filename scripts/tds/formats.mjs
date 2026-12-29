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
