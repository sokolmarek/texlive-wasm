// Whether the metrics that TeX sets a text with belong to the letters that it draws.
//
// No side effects, so the tests can import it.

import { FONT_MAP, fontLines } from './fonts.mjs';
import { readEncoding, tfmSize, tfmWidths } from './tfm.mjs';
import { readType1 } from './type1.mjs';

/** In thousandths of the size of a font. Many outlines have whole numbers as widths. */
const TOLERANCE = 1.05;

/** What a font is in that says no more than StandardEncoding. */
const STANDARD_ENCODING = 'fonts/enc/dvips/base/8a.enc';

/**
 * Fonts that differ in TeX Live 2023 as well, with the same files and the same line in the
 * font map, so a document looks here as it does there. For each the most characters that
 * may differ, and by how much at most.
 */
export const KNOWN = [
  // Metrics for more sizes than there are outlines. The maps of amsfonts give them those
  // of the nearest size.
  [/^(cmbxti7|cmbxti12|cmitt12|cmsl6|wncy(b|i|r|ss)[5-9]|eu[frs][bm][689])$/, 128, 585],

  // The Helvetica of URW has a wider degree sign, and wider fractions and small figures,
  // than the one of Adobe that the metrics are from.
  [/^(phv|rtxphv)[br]o?8?[ry]?$/, 8, 279],
  // The encoding LY1 has a space at 160, for which there is nothing to draw.
  [/^p(ag|bk|cr|hv|nc|pl|tm|zc)[a-z]+8y[en]?$/, 1, 601],

  // Outlines that somebody else has drawn after the metrics, or that are rounded.
  [/^(cmssdc10|cmtex9|logo9|fey[bm][lor]10|fib[or]84|xycirc10|xydash10)$/, 56, 23],
  [/^(knit\w+|fplmbb|rtxbmi|ntxb?sym|fxlri-[57]alt|stix2-mathrm)$/, 240, 31],

  // Characters without an outline, which are in the metric all the same.
  [/^(wasy[689]|arrow)$/, 7, 1843],
  [/^fxl[rz]i-[57]letters$/, 65, 627],
  [/^ntxsups-\w+-ts1$/, 19, 370],
  [/^XCharter1?TH-BoldItalic-(osf|tlf)-(ot1|t1|ly1)$/, 22, 591],

  // Single signs of which the font has another version by now: the Greek mu, capitals of
  // the small Greek, figures in the old style, extensible brackets and integrals.
  [/^(pplrc8r|gkbu?i7a|kbu?i8r|zpl-\w+-(tlf|osf|lf|tosf)-ly1)$/, 1, 131],
  [/^zpl(numr|dnom|subs)-\w+-(ot1|t1|ly1)$/, 12, 193],
  [/^ztmbsl-(tlf|osf|lf|tosf)-(t1|texnansi)$/, 3, 404],
  [/^XCharter(1?TH-Italic-osf-(ot1|t1|ly1)|-(Bol-)?osf|-(Bol)?Ita-alph)$/, 9, 64],
  [/^libertinust1-math(it|it-bold|ex|bb|sym)$/, 23, 181],
  [/^(fourier-mex|zplb?sy)$/, 91, 429],
  [/^(stix2-mathcal|yrcmex10)$/, 156, 1012],
];

/** Fonts whose outlines TeX Live does not have, because they are sold or were renamed,
 *  or has only in libertinus-type1, which is not in this tree. */
const WITHOUT_OUTLINES = [
  /^fut[bcrs]\w*8[rx]$/,
  /^fourier-ligs-it$/,
  /^uag[br][io]?8r$/,
  /^Cochineal-(Sups-)?Bolditalic-/,
  /^eksbui8r$/,
  /^LibertinusSerif-/,
];

/** The EC and TC fonts, whose names end with their size in hundredths of a point. */
const EC_FONT = /^(?:ec|tc)[a-z]{2}(\d{4})$/;

/** The paths of the font files by kind and name. */
function fontFiles(files) {
  const found = { tfm: new Map(), type1: new Map(), enc: new Map() };
  for (const path of files.keys()) {
    const [, kind, name] = /^fonts\/(tfm|type1|enc)\/(?:.*\/)?([^/]+)$/.exec(path) ?? [];
    if (kind) found[kind].set(name, [...(found[kind].get(name) ?? []), path]);
  }
  return found;
}

/** The characters whose width in the metric is another one than that of their glyph. */
function differences(metric, encoding, glyphs, extension) {
  const found = [];
  for (const [code, width] of metric) {
    // Nothing is drawn for a character without a glyph.
    const drawn = (glyphs.get(encoding[code]) ?? 0) * extension;
    const off = Math.abs(width - drawn);
    if (off > TOLERANCE) found.push({ glyph: encoding[code] ?? code, width, drawn, off });
  }
  return found.sort((a, b) => b.off - a.off);
}

/**
 * Compares the metric of each font in the font map with the outlines that the map gives it.
 * `files` are those of a bundle, by path, or of bundles that are loaded together. Returns
 * how many fonts have been compared, and a line about each one that is wrong.
 *
 * A font without a metric is left out, because TeX cannot load it. One with a metric and
 * without a line in the map ends a run without a PDF. TeX Live has many of these, for which
 * it makes pictures, but an EC or TC font is one that LaTeX asks for by itself.
 */
export function wrongWidths(files) {
  const { tfm, type1, enc } = fontFiles(files);
  const cache = new Map();
  const read = (path, reader) => {
    if (!cache.has(path)) cache.set(path, reader(files.get(path)));
    return cache.get(path);
  };
  const vectorAt = (path) => read(path, (body) => readEncoding(body.toString('latin1')));

  let compared = 0;
  const wrong = [];
  const lines = fontLines(files.get(FONT_MAP));
  for (const [file, [path]] of tfm) {
    const font = file.replace(/\.tfm$/, '');
    const [, size] = EC_FONT.exec(font) ?? [];
    if (!size) continue;
    if (!lines.has(font)) wrong.push(`${font} has no line in the font map`);
    // As wide as another size of the same design, so the widths alone do not tell.
    const points = tfmSize(files.get(path));
    if (Math.abs(points - size / 100) > 0.01) {
      wrong.push(`${font} has the metric of a font of ${points.toFixed(2)} points`);
    }
  }
  for (const [font, line] of lines) {
    const metrics = tfm.get(`${font}.tfm`) ?? [];
    if (metrics.length === 0) continue;
    // TeX takes one of them, and nobody knows which.
    if (metrics.length > 1) wrong.push(`${font} has several metrics: ${metrics.join(', ')}`);

    const program = /[^\s<[]+\.pf[ab](?=\s|$)/.exec(line)?.[0];
    const vector = /[^\s<[]+\.enc(?=[\s<]|$)/.exec(line)?.[0];
    if (!type1.has(program)) {
      if (!WITHOUT_OUTLINES.some((names) => names.test(font))) {
        wrong.push(`${font} has no outlines: ${program ?? line}`);
      }
      continue;
    }
    const outlines = read(type1.get(program)[0], readType1);
    const encodingFile = vector ? enc.get(vector)?.[0] : STANDARD_ENCODING;
    const isBuiltIn = !vector && outlines.encoding;
    if (!isBuiltIn && !files.has(encodingFile)) {
      wrong.push(`${font} has no encoding: ${vector ?? STANDARD_ENCODING}`);
      continue;
    }
    compared++;
    // Slanted letters are as wide as upright ones.
    const extension = Number(/(\S+)\s+ExtendFont/.exec(line)?.[1].replace('"', '') ?? 1);
    const found = differences(
      read(metrics[0], tfmWidths),
      isBuiltIn ? outlines.encoding : vectorAt(encodingFile),
      outlines.widths,
      extension,
    );
    if (found.length === 0) continue;
    const [{ glyph, width, drawn, off }] = found;
    if (KNOWN.some(([names, count, by]) => names.test(font) && found.length <= count && off <= by))
      continue;
    wrong.push(
      `${font} is drawn by ${program}, which has other widths than its metric for ` +
        `${found.length} characters: ${glyph} is ${Math.round(drawn)} wide, not ${Math.round(width)}`,
    );
  }
  return { compared, wrong };
}

/** What stands in a log for a list that can have hundreds of lines. */
export function shortList(wrong, most = 10) {
  const more = wrong.length > most ? [`and ${wrong.length - most} more`] : [];
  return [...wrong.slice(0, most), ...more].map((line) => `\n    ${line}`).join('');
}
