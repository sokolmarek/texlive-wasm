// Font maps, and Latin Modern under the names of the fonts that LaTeX asks for.
//
// No side effects, so the tests can import it.

/** The one font map that pdfTeX and xdvipdfmx read. */
export const FONT_MAP = 'fonts/map/pdftex/updmap/pdftex.map';

/** The lines of a font map by the font they are for. */
export function fontLines(map) {
  const lines = map
    .toString('latin1')
    .split(/\r?\n/)
    .map((line) => line.trim());
  return new Map(
    lines.filter((line) => /^[^%*#;\s]/.test(line)).map((line) => [line.split(/\s/, 1)[0], line]),
  );
}

/** pdfTeX reads one font map, and warns about a second line for a font. */
export function mergeFontMap(map, more) {
  const known = fontLines(map);
  const added = more.filter((line) => {
    const font = line.split(/\s/, 1)[0];
    return !known.has(font) && known.set(font, line);
  });
  return Buffer.from(`${[map.toString('latin1').trimEnd(), ...added].join('\n')}\n`, 'latin1');
}

// The fonts LaTeX asks for with \usepackage[T1]{fontenc}, and for the bullets of
// a plain list, are drawn by the cm-super package, which is under the GPL and has
// 60 MB. Without them such a document gives no PDF at all. Latin Modern has the
// same design, and stands in for them under their names.
const ROMAN = ['r', { 500: 5, 600: 6, 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const BOLD = ['bx', { 500: 5, 600: 6, 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const SLANTED = ['ro', { 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const ITALIC = ['ri', { 700: 7, 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const SANS = ['ss', { 800: 8, 900: 9, 1000: 10, 1200: 12, 1728: 17 }];
const SANS_SLANTED = ['sso', SANS[1]];
const TYPEWRITER = ['tt', { 800: 8, 900: 9, 1000: 10, 1200: 12 }];
const single = (name) => [name, { 1000: 10 }];

const STAND_INS = {
  rm: ROMAN,
  sl: SLANTED,
  ti: ITALIC,
  ci: ITALIC,
  cc: single('csc'),
  bx: BOLD,
  rb: single('b'),
  bi: single('bxi'),
  bl: single('bxo'),
  xc: single('csc'),
  ui: single('u'),
  sc: single('csco'),
  oc: single('csco'),
  ss: SANS,
  si: SANS_SLANTED,
  sx: single('ssbx'),
  so: single('ssbo'),
  tt: TYPEWRITER,
  st: single('tto'),
  it: single('tti'),
  tc: single('tcsc'),
  vt: single('vtt'),
  vi: single('vtto'),
};
/** The fonts of the class slides. */
const SLIDES = {
  eclq8: 'ec-lmssq8',
  ecli8: 'ec-lmssqo8',
  eclb8: 'ec-lmssqbx8',
  eclo8: 'ec-lmssqbo8',
  ecltt8: 'ec-lmtt8',
};
const SIZES = [500, 600, 700, 800, 900, 1000, 1095, 1200, 1440, 1728, 2074, 2488, 2986, 3583];

/** The name of an EC or TC font, from its style and its size in hundredths of a point. */
const fontName = (style, size) => `${style}${String(size).padStart(4, '0')}`;

/** Every EC and TC font name with the Latin Modern font that stands in for it, and its
 *  own size in points. */
export function standInFonts() {
  const fonts = [];
  for (const [prefix, encoding] of [
    ['ec', 'ec-lm'],
    ['tc', 'ts1-lm'],
  ]) {
    for (const [style, [name, designs]] of Object.entries(STAND_INS)) {
      const drawn = Object.keys(designs).map(Number);
      for (const size of SIZES) {
        const design = designs[drawn.filter((d) => d <= size).pop() ?? drawn[0]];
        fonts.push([fontName(prefix + style, size), `${encoding}${name}${design}`, size / 100]);
      }
    }
  }
  return [
    ...fonts,
    ...SIZES.map((size) => [fontName('ecdh', size), 'ec-lmdunh10', size / 100]),
    ...Object.entries(SLIDES).map(([name, source]) => [name, source, 8]),
    ['ecssdc10', 'ec-lmssdc10', 10],
  ];
}

/** A metric (TFM) whose font has `points` as its size where a document asks for none. */
function atSize(metric, points) {
  const changed = Buffer.from(metric);
  changed.writeInt32BE(Math.round(points * 2 ** 20), 28);
  return changed;
}

/**
 * The font map lines for the EC and TC fonts, and their metrics. These are always those
 * of Latin Modern: the ones that TeX Live has for the EC fonts belong to other outlines,
 * with other widths and fewer kerns.
 *
 * `placeOf` tells where the tree has a metric of that name. The new one takes this place:
 * TeX reads the first metric that it finds, and an app can load the core bundle next to an
 * older tree, whose metrics then have to be replaced as well.
 */
export function standIns(tree, placeOf = () => undefined) {
  const lines = fontLines(tree.get(FONT_MAP));
  const files = new Map();
  const mapLines = [];
  for (const [name, source, points] of standInFonts()) {
    const metrics = tree.get(`fonts/tfm/public/lm/${source}.tfm`);
    const line = lines.get(source);
    if (!metrics || !line) throw new Error(`The tree has no ${source} for ${name}`);
    const place = placeOf(name) ?? `fonts/tfm/texlive-wasm/${name}.tfm`;
    files.set(place, atSize(metrics, points));
    mapLines.push(name + line.slice(source.length));
  }
  return { files, mapLines };
}
