#!/usr/bin/env node
/**
 * smoke-packages.mjs — typeset what scripts/add-packages.mjs added: documents in
 * other languages, with other fonts, and in the classes of publishers.
 *
 * TeX reports a font without metrics as an error, and one without outlines only
 * by stopping at the very end, so each document has to give a PDF and exit with 0. The
 * format has to be of the same LaTeX as the packages next to it.
 *
 *   node scripts/smoke-packages.mjs                 the whole tree
 *   node scripts/smoke-packages.mjs core languages  only what these bundles hold
 *
 * A bundle can lack a file that the tree has, which only the second one finds.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LATEX, releaseProblems } from './tds/formats.mjs';
import { ARTIFACTS, treeFiles } from './tds/tree.mjs';

const ENGINE = join(ARTIFACTS, 'pdflatex/emscripten/pdflatex.js');
const T = '/texmf-dist';

const SHAPES = 'a \\textbf{b} \\textit{i} \\textsc{c} \\textsf{s} \\texttt{t} $\\sum x^2$';
const inLanguage = (name, encoding, words, extra = '') =>
  `\\documentclass{book}\\usepackage[${encoding}]{fontenc}${extra}\\usepackage[${name}]{babel}\n` +
  `\\begin{document}\\tableofcontents\\chapter{One}\\today\\ ${words} \\textbf{${words}} ` +
  `\\textit{${words}} \\textsc{${words}} \\textsf{${words}} \\begin{itemize}\\item a\\end{itemize}` +
  `\\showhyphens{${words}}\\end{document}`;
const withFont = (packages) =>
  `\\documentclass{article}\\usepackage[T1]{fontenc}\\usepackage{${packages}}` +
  `\\begin{document}${SHAPES} \\[\\int_0^1 \\alpha\\] \\end{document}`;
const inClass = (name) =>
  `\\documentclass{${name}}\\begin{document}\\section{One}${SHAPES}\\end{document}`;

/** The document, a file that it needs, and what its log has to contain. */
const DOCUMENTS = {
  // The patterns are in the format, and TeX prints where it can break a word.
  czech: [inLanguage('czech', 'T1', 'nezpochybnitelnými'), 'czech.ldf', /ne-zpo-chyb-ni-tel-n/],
  german: [inLanguage('ngerman', 'T1', 'Silbentrennung'), 'ngermanb.ldf', /Sil-ben-tren-nung/],
  // Without lmodern these are the EC fonts, which Latin Modern stands in for.
  french: [inLanguage('french', 'T1', 'constitution'), 'french.ldf', /consti-tu-tion/],
  russian: [inLanguage('russian', 'T2A', 'Привет мир'), 'russianb.ldf'],
  greek: [inLanguage('greek', 'LGR', 'Καλημέρα', '\\usepackage{lmodern}'), 'lgrlmr.fd'],
  vietnamese: [inLanguage('vietnamese', 'T5', 'Tiếng Việt'), 'vntex.sty'],
  newtx: [withFont('newtxtext,newtxmath'), 'newtxtext.sty'],
  newpx: [withFont('newpxtext,newpxmath'), 'newpxtext.sty'],
  libertine: [withFont('libertine,libertinust1math,inconsolata'), 'libertine.sty'],
  fourier: [withFont('fourier'), 'fourier.sty'],
  gyre: [withFont('tgpagella,tgheros,tgcursor'), 'tgpagella.sty'],
  source: [withFont('sourcesanspro,sourcecodepro,fontawesome5'), 'sourcesanspro.sty'],
  // These have to work with the core bundle alone.
  thesis: [
    '\\documentclass[12pt]{report}\\usepackage[T1]{fontenc}\\usepackage{lmodern,microtype}' +
      '\\usepackage[english]{babel}\\usepackage{csquotes}\\usepackage[table]{xcolor}' +
      '\\usepackage[backend=bibtex,style=authoryear]{biblatex}' +
      '\\usepackage{geometry,fancyhdr,titlesec,tocloft,tocbibind,appendix,setspace,parskip}' +
      '\\usepackage{mathtools,amssymb,mathrsfs,stmaryrd,cancel,siunitx,physics}' +
      '\\usepackage{booktabs,multirow,makecell,longtable,tabularx,threeparttable,pdflscape}' +
      '\\usepackage{graphicx,caption,subcaption,float,wrapfig,adjustbox,pdfpages}' +
      '\\usepackage{listings,fancyvrb,algorithm,algpseudocode,pifont,marvosym,wasysym,dsfont}' +
      '\\usepackage{enumitem,footmisc,comment,lipsum,soul,ulem,xurl,todonotes,pgfplots}' +
      '\\usepackage[most]{tcolorbox}\\usepackage[version=4]{mhchem}' +
      '\\usepackage{hyperref,cleveref,acronym,glossaries,fontawesome5}\\pagestyle{fancy}' +
      '\\pgfplotsset{compat=newest}\\usetikzlibrary{positioning,calc,shapes,arrows.meta}' +
      `\\begin{document}\\chapter{One}\\lipsum[1] ${SHAPES} \\ding{51}\\Letter\\smiley\\faHome ` +
      '$\\mathscr{A}\\mathds{1}\\llbracket x$ \\ce{H2O} \\SI{3}{\\metre} \\todo{a}' +
      '\\begin{tikzpicture}\\begin{axis}\\addplot{x^2};\\end{axis}\\end{tikzpicture}' +
      '\\begin{tcolorbox}a\\end{tcolorbox}\\lstinline[language=Python]|x = 1|\\end{document}',
    'report.cls',
  ],
  times: [withFont('mathptmx,helvet,courier'), 'mathptmx.sty'],
  slides: [
    '\\documentclass{beamer}\\usetheme{Madrid}\\begin{document}\\begin{frame}{Title}' +
      '\\begin{block}{Block}$x$\\end{block}\\begin{itemize}\\item a\\end{itemize}\\end{frame}\\end{document}',
    'report.cls',
  ],
  memoir: [
    '\\documentclass{memoir}\\begin{document}\\chapter{One}Text\\end{document}',
    'report.cls',
  ],
  acmart: [inClass('acmart'), 'libertine.sty'],
  // These are set in newtx, and stop without it.
  asmeconf: [inClass('asmeconf'), 'newtxsf.sty'],
  asmejour: [inClass('asmejour'), 'newtxsf.sty'],
  prtec: [
    // The class loads hyperxmp before hyperref, which this hyperxmp takes for a mistake.
    `\\csname disable@package@load\\endcsname{hyperxmp}{}${inClass('prtec')}`,
    'newtxtext.sty',
  ],
  rollback: [
    '\\RequirePackage[2022-06-01]{latexrelease}\\documentclass{article}\\begin{document}' +
      `\\typeout{This is ^^J\\fmtversion}${SHAPES}\\end{document}`,
    'report.cls',
    /^2022-06-01$/m,
  ],
  elsarticle: [inClass('elsarticle'), 'report.cls'],
  ieee: [inClass('IEEEtran'), 'report.cls'],
  llncs: [inClass('llncs'), 'report.cls'],
  revtex: [inClass('revtex4-2'), 'report.cls'],
};

const files = new Map();
const names = new Set();
const folderSet = new Set();
for (const [path, body] of treeFiles(process.argv.slice(2))) {
  if (/\.(otf|ttf)$/.test(path)) continue;
  files.set(path, new Uint8Array(body));
  names.add(path.slice(path.lastIndexOf('/') + 1));
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    folderSet.add(path.slice(0, end));
  }
}
const folders = [...folderSet].sort();
const latex = Buffer.from(files.get(LATEX));
const { default: create } = await import(pathToFileURL(ENGINE).href);

let failed = 0;
for (const [name, [tex, needs, expected]] of Object.entries(DOCUMENTS)) {
  if (!names.has(needs)) {
    console.log(`- ${name}: skipped, the tree has no ${needs}`);
    continue;
  }
  const { FS, callMain } = await create({
    noInitialRun: true,
    thisProgram: '/bin/pdflatex',
    print() {},
    printErr() {},
  });
  FS.mkdir(T);
  for (const path of folders) FS.mkdir(`${T}/${path}`);
  for (const [path, body] of files) FS.writeFile(`${T}/${path}`, body, { canOwn: true });
  FS.mkdir('/bin');
  FS.writeFile('/bin/pdflatex', new Uint8Array());
  FS.mkdir('/project');
  FS.chdir('/project');
  FS.writeFile('/project/main.tex', tex);
  let code;
  try {
    code = callMain([
      '-interaction=nonstopmode',
      `-fmt=${T}/web2c/pdftex/pdflatex.fmt`,
      ...Object.entries({
        TEXMFCNF: `${T}/web2c`,
        TEXMF: T,
        TEXMFDIST: T,
        TEXINPUTS: `.;${T}/tex//`,
        TFMFONTS: `${T}/fonts/tfm//`,
        VFFONTS: `${T}/fonts/vf//`,
        T1FONTS: `${T}/fonts/type1//`,
        ENCFONTS: `${T}/fonts/enc//`,
        TEXFONTMAPS: `${T}/fonts/map//`,
        max_print_line: '2000',
      }).map(([key, value]) => `-cnf-line=${key}=${value}`),
      'main.tex',
    ]);
  } catch (e) {
    code = e?.status ?? String(e);
  }
  const log = FS.readFile('/project/main.log', { encoding: 'utf8' });
  const problems = log.match(/^! .*|^LaTeX Font Warning: Font shape .* undefined/gm) ?? [];
  problems.push(...releaseProblems(log, latex));
  if (!FS.analyzePath('/project/main.pdf').exists) problems.push('no PDF');
  if (code !== 0) problems.push(`exit code ${code}`);
  if (expected && !expected.test(log)) problems.push(`the log does not have ${expected}`);
  if (problems.length > 0) failed++;
  console.log(
    `${problems.length > 0 ? '✗' : '✓'} ${name}${problems.map((p) => `\n    ${p}`).join('')}`,
  );
}
console.log(failed > 0 ? `${failed} documents failed` : 'every document has its PDF');
process.exit(failed > 0 ? 1 : 0);
