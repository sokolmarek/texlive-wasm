/**
 * Documents to measure with. They are made up on the spot, always the same ones,
 * and look like what people write: running text with formulas, tables, pictures,
 * citations and references, not one feature repeated.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = (
  'the of a measurement analysis model shows that results are consistent with theory and previous work which ' +
  'however requires additional assumptions about boundary conditions because experimental uncertainty dominates ' +
  'whenever temperature increases significantly therefore we estimate parameters using regularization while ' +
  'keeping computational complexity reasonable for practical applications in medicine engineering physics ' +
  'electrophysiological recordings contain artefacts caused by movement so preprocessing removes segments ' +
  'whose amplitude exceeds a threshold determined empirically from calibration signals every participant gave ' +
  'informed consent before entering this study and all procedures followed institutional guidelines'
).split(' ');

const crc = (bytes) => {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
};
/** A picture with a gradient, as a program that draws charts would write it. */
export function png(width, height, seed) {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0, i = 0; y < height; y++) {
    raw[i++] = 0;
    for (let x = 0; x < width; x++) {
      raw[i++] = (x * seed) & 255;
      raw[i++] = (y * 3 + seed) & 255;
      raw[i++] = ((x ^ y) * 5) & 255;
    }
  }
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'latin1');
    Buffer.from(body).copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
      chunk('IHDR', head),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', new Uint8Array()),
    ]),
  );
}

/** A thesis in chapters. One chapter comes to about 11 pages. */
export function thesis(chapters, { microtype = false, language = 'english' } = {}) {
  const r = random(chapters * 7919 + 17);
  const pick = (n) => Math.floor(r() * n);
  const sentence = () => {
    const words = Array.from({ length: 9 + pick(16) }, () => WORDS[pick(WORDS.length)]);
    if (r() < 0.12) words.splice(4, 0, `$x_{${pick(9)}} = \\alpha^{${pick(9)}} + \\beta$`);
    if (r() < 0.08)
      words.splice(6, 0, `\\emph{${WORDS[pick(WORDS.length)]} ${WORDS[pick(WORDS.length)]}}`);
    const text = words.join(' ');
    return `${text[0].toUpperCase()}${text.slice(1)}.`;
  };
  const paragraph = () => Array.from({ length: 4 + pick(5) }, sentence).join('\n');
  const files = new Map();
  const names = [];
  const entries = [];
  for (let c = 1; c <= chapters; c++) {
    const id = String(c).padStart(2, '0');
    const out = [`\\chapter{Chapter about ${WORDS[pick(WORDS.length)]} ${c}}\\label{ch:${id}}`];
    for (let s = 1; s <= 5; s++) {
      out.push(`\\section{Section ${s} on ${WORDS[pick(WORDS.length)]}}\\label{sec:${id}-${s}}`);
      for (let p = 0; p < 5; p++) {
        const cite = 1 + pick(chapters * 4);
        out.push(
          `${paragraph()} See Section~\\ref{sec:${id}-${1 + pick(5)}} and the work of~\\cite{key${cite}}.\\index{${WORDS[pick(WORDS.length)]}}\n`,
        );
        if (p === 1) {
          out.push(
            `\\begin{align}\n  \\int_0^\\infty f_{${s}}(t)\\,dt &= \\sum_{n=1}^{N} \\frac{a_n}{n^2 + \\lambda_{${c}}} \\label{eq:${id}-${s}}\\\\\n  \\mathbf{A}\\,\\vec{x} &= \\sqrt{b^2 - 4ac} + \\left(\\frac{\\partial u}{\\partial t}\\right)^{${s}}\n\\end{align}\n`,
          );
        }
      }
      if (s === 2) {
        const rows = Array.from(
          { length: 10 },
          (_, i) =>
            `  Sample ${i + 1} & ${(r() * 100).toFixed(2)} & ${(r() * 10).toFixed(3)} & ${pick(900)} \\\\`,
        );
        out.push(
          `\\begin{table}[ht]\\centering\n\\caption{Results of chapter ${c}}\\label{tab:${id}}\n\\begin{tabular}{lrrr}\\toprule\n  Name & Mean & Deviation & Count \\\\ \\midrule\n${rows.join('\n')}\n\\bottomrule\\end{tabular}\\end{table}\n`,
        );
      }
      if (s === 4) {
        files.set(`figures/f${id}.png`, png(480, 320, c + 2));
        out.push(
          `\\begin{figure}[ht]\\centering\n\\includegraphics[width=.7\\textwidth]{figures/f${id}}\n\\caption{Signal of chapter ${c}, see Table~\\ref{tab:${id}} and~\\eqref{eq:${id}-1}}\\label{fig:${id}}\n\\end{figure}\n`,
        );
      }
    }
    files.set(`chapters/ch${id}.tex`, out.join('\n'));
    names.push(`chapters/ch${id}`);
  }
  for (let k = 1; k <= chapters * 4; k++) {
    entries.push(
      `@article{key${k},\n  author = {Author, Anna${k} and Writer, Will},\n  title = {A study of ${WORDS[pick(WORDS.length)]} and ${WORDS[pick(WORDS.length)]}},\n  journal = {Journal of Examples},\n  year = {${1990 + (k % 35)}},\n  volume = {${1 + (k % 60)}},\n  pages = {${k}--${k + 9}}\n}`,
    );
  }
  files.set('refs.bib', entries.join('\n\n'));
  files.set(
    'main.tex',
    `\\documentclass[11pt,a4paper]{report}
\\usepackage[T1]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage[${language}]{babel}
\\usepackage{amsmath,amssymb,graphicx,booktabs,xcolor}
${microtype ? '\\usepackage{microtype}\n' : ''}\\usepackage[margin=2.7cm]{geometry}
\\usepackage{makeidx}\\makeindex
\\usepackage[colorlinks]{hyperref}
\\title{A thesis to measure with}\\author{Nobody}
\\begin{document}
\\maketitle\\tableofcontents\\listoffigures
${names.map((n) => `\\include{${n}}`).join('\n')}
\\bibliographystyle{plain}\\bibliography{refs}
\\printindex
\\end{document}
`,
  );
  return files;
}

/** Slides that are drawn with TikZ. */
export function slides(count) {
  const files = new Map();
  const frames = Array.from(
    { length: count },
    (_, i) => `\\begin{frame}{Slide ${i + 1}}
\\begin{columns}\\column{.45\\textwidth}\\begin{itemize}\\item<1-> First point ${i}\\item<2-> Second $e^{i\\pi}$\\end{itemize}
\\column{.5\\textwidth}\\begin{tikzpicture}[scale=.6]
\\draw[->] (0,0) -- (6,0);\\draw[->] (0,0) -- (0,4);
\\foreach \\x in {0,0.25,...,5.5} \\fill[blue!${10 + ((i * 7) % 80)}] (\\x,{2+1.6*sin(\\x*${40 + i} )}) circle (2.4pt);
\\node[draw,rounded corners,fill=yellow!20] at (3,3.6) {Step ${i}};
\\end{tikzpicture}\\end{columns}\\end{frame}`,
  );
  files.set(
    'main.tex',
    `\\documentclass{beamer}\\usetheme{Madrid}\\usepackage{tikz}\n\\title{Slides}\\author{Nobody}\n\\begin{document}\n\\frame{\\titlepage}\n${frames.join('\n')}\n\\end{document}\n`,
  );
  return files;
}

/** A thesis that depends on the sizes of its files, which almost none does. */
function sizes(chapters) {
  const files = thesis(chapters);
  const text =
    'Sizes: \\pdffilesize{chapters/ch03.tex} and ' +
    '\\ExplSyntaxOn\\file_size:n{chapters/ch04.tex}\\ExplSyntaxOff\n\n';
  files.set('chapters/ch01.tex', files.get('chapters/ch01.tex') + text);
  // LaTeX takes the one without an ending as soon as they are not equally long.
  files.set('extra', 'the file without an ending ');
  files.set('extra.tex', 'the file with a longer name');
  files.set('chapters/ch02.tex', `${files.get('chapters/ch02.tex')}\n\\input{extra}\n`);
  return files;
}

/** `thesis9`, `micro9`, `sizes9` or `slides20` by name, or the files of a folder. */
export function documentOf(name) {
  const [, kind, size] = /^(thesis|micro|sizes|slides)(\d+)$/.exec(name) ?? [];
  if (kind === 'sizes') return sizes(+size);
  if (kind === 'slides') return slides(+size);
  if (kind) return thesis(+size, { microtype: kind === 'micro' });
  const files = readdirSync(name, { recursive: true, withFileTypes: true }).filter((e) =>
    e.isFile(),
  );
  return new Map(
    files.map((e) => {
      const path = join(e.parentPath, e.name);
      return [path.slice(name.replace(/\/$/, '').length + 1), new Uint8Array(readFileSync(path))];
    }),
  );
}
