import { describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as fontsModule from '../scripts/tds/fonts.mjs';
// @ts-expect-error plain JavaScript without types
import * as tfmModule from '../scripts/tds/tfm.mjs';
// @ts-expect-error plain JavaScript without types
import * as type1Module from '../scripts/tds/type1.mjs';
// @ts-expect-error plain JavaScript without types
import * as widthsModule from '../scripts/tds/widths.mjs';
import { OP, SBW, metric, num, type1Font, wide, type Type1Spec } from './fonts';

type Files = Map<string, Buffer>;

const { FONT_MAP } = fontsModule as { FONT_MAP: string };
const standInFonts = fontsModule.standInFonts as () => [string, string, number][];
const standIns = fontsModule.standIns as (
  tree: { get(path: string): Buffer | undefined },
  placeOf?: (font: string) => string | undefined,
) => { files: Files; mapLines: string[] };
const tfmSize = tfmModule.tfmSize as (tfm: Buffer) => number;
const tfmWidths = tfmModule.tfmWidths as (tfm: Buffer) => Map<number, number>;
const readType1 = type1Module.readType1 as (font: Buffer) => {
  widths: Map<string, number>;
  encoding: string[] | null;
};
const wrongWidths = widthsModule.wrongWidths as (files: Files) => {
  compared: number;
  wrong: string[];
};
const { KNOWN } = widthsModule as { KNOWN: [RegExp, number, number][] };
const shortList = widthsModule.shortList as (wrong: string[], most?: number) => string;

describe('the reader of Type 1 fonts', () => {
  const widthsOf = (spec: Type1Spec) => Object.fromEntries(readType1(type1Font(spec)).widths);

  it('finds the width in every way that a glyph can set it', () => {
    const subroutines = {
      1: [...num(0), ...num(333), ...OP.hsbw, ...OP.return],
      // Leaves a number for the program that calls it.
      2: [...num(777), ...OP.return],
    };
    expect(
      widthsOf({
        subroutines,
        glyphs: {
          plain: wide(500),
          nothing: wide(0),
          left: [...num(-250), ...num(300), ...OP.hsbw],
          sideways: [...num(0), ...num(0), ...num(600), ...num(0), ...SBW],
          negative: [...num(0), ...num(-500), ...num(-2), ...OP.div, ...OP.hsbw],
          fraction: [...num(0), ...num(2501), ...num(2), ...OP.div, ...OP.hsbw],
          called: [...num(1), ...OP.callsubr, ...OP.endchar],
          returned: [...num(0), ...num(2), ...OP.callsubr, ...OP.hsbw],
        },
      }),
    ).toEqual({
      plain: 500,
      nothing: 0,
      left: 300,
      sideways: 600,
      negative: 250,
      fraction: 1250.5,
      called: 333,
      returned: 777,
    });
  });

  it('reads binary files, hexadecimal ones, and other numbers of random bytes', () => {
    const glyphs = { a: 444, 'b.alt': 555 };
    for (const spec of [{}, { format: 'hexadecimal' }, { random: 0 }, { random: 7 }] as const) {
      expect(widthsOf({ glyphs, ...spec }), JSON.stringify(spec)).toEqual(glyphs);
    }
    expect(widthsOf({ glyphs, matrix: '0.0005 0 0 0.0005 0 0' })).toEqual({
      a: 222,
      'b.alt': 277.5,
    });
    expect(() => readType1(Buffer.from('%!PS\n/Encoding'))).toThrow(/not a Type 1 font/);
  });

  it('reads the encoding of a font, unless it is the one of Adobe', () => {
    const encodingOf = (encoding: string) =>
      readType1(type1Font({ glyphs: { a: 1 }, encoding })).encoding;
    expect(encodingOf('StandardEncoding def')).toBeNull();
    const own = encodingOf('256 array\ndup 2 /two put\ndup 8#101 /octal put\ndup 16#ff/last put');
    expect(own).toHaveLength(256);
    expect([own![2], own![65], own![255]]).toEqual(['two', 'octal', 'last']);
    expect(own![3]).toBeUndefined();
  });
});

describe('the metrics of the T1 fonts', () => {
  const sources = new Set(standInFonts().map(([, source]) => source));
  const tree = (): Files =>
    new Map([
      [FONT_MAP, Buffer.from([...sources].map((s) => `${s} Name <${s}.pfb`).join('\n'))],
      ...Array.from(sources, (source, i) => {
        const path = `fonts/tfm/public/lm/${source}.tfm`;
        return [path, metric([400 + i])] as [string, Buffer];
      }),
    ]);
  const own = (font: string) => `fonts/tfm/jknappen/ec/${font}.tfm`;

  it('are those of the Latin Modern font that draws them, also where the font has its own', () => {
    const files = tree();
    files.set(own('ecrm1000'), metric([999]));
    const { files: made, mapLines } = standIns(files, (font) =>
      files.has(own(font)) ? own(font) : undefined,
    );
    const names = standInFonts().map(([name]) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(made.size).toBe(names.length);
    expect(mapLines).toContain('ecrm1000 Name <ec-lmr10.pfb');
    const lmr10 = files.get('fonts/tfm/public/lm/ec-lmr10.tfm')!;
    expect(tfmWidths(made.get(own('ecrm1000'))!)).toEqual(tfmWidths(lmr10));
    expect(tfmWidths(made.get('fonts/tfm/texlive-wasm/ecrm1095.tfm')!)).toEqual(tfmWidths(lmr10));
  });

  it('take the place of the others, so that a core bundle repairs an older tree', () => {
    const { files: made } = standIns(tree(), (font) =>
      font.startsWith('ecrm') ? own(font) : undefined,
    );
    expect(made.has(own('ecrm1000'))).toBe(true);
    expect(made.has('fonts/tfm/texlive-wasm/ecrm1000.tfm')).toBe(false);
    expect(made.has('fonts/tfm/texlive-wasm/tctc1000.tfm')).toBe(true);
  });

  it('have the size of the EC font, and leave the one of Latin Modern alone', () => {
    const files = tree();
    const { files: made } = standIns(files);
    const sizeOf = (font: string) => tfmSize(made.get(`fonts/tfm/texlive-wasm/${font}.tfm`)!);
    for (const [font, size] of [
      ['ecrm1000', 10],
      ['ecrm1095', 10.95],
      ['ecbx0500', 5],
      ['tcrm3583', 35.83],
      ['ecdh1728', 17.28],
      ['eclq8', 8],
      ['ecssdc10', 10],
    ] as const) {
      expect(sizeOf(font), font).toBeCloseTo(size, 5);
    }
    expect(tfmSize(files.get('fonts/tfm/public/lm/ec-lmr10.tfm')!)).toBe(10);
  });

  // The comparison of widths cannot see a mix-up here: metric and outline would both be
  // those of the wrong font.
  it('belong to the font of the same shape', () => {
    const drawn = new Map(standInFonts().map(([name, source]) => [name, source]));
    for (const [style, shape] of Object.entries({
      rm: 'r10',
      sl: 'ro10',
      ti: 'ri10',
      ci: 'ri10', // The classical italic, which Latin Modern does not have.
      cc: 'csc10',
      sc: 'csco10',
      oc: 'csco10',
      ui: 'u10',
      bx: 'bx10',
      rb: 'b10',
      bi: 'bxi10',
      bl: 'bxo10',
      xc: 'csc10', // Latin Modern has no bold small capitals.
      ss: 'ss10',
      si: 'sso10',
      sx: 'ssbx10',
      so: 'ssbo10',
      tt: 'tt10',
      st: 'tto10',
      it: 'tti10',
      tc: 'tcsc10',
      vt: 'vtt10',
      vi: 'vtto10',
    })) {
      expect(drawn.get(`ec${style}1000`), `ec${style}`).toBe(`ec-lm${shape}`);
      expect(drawn.get(`tc${style}1000`), `tc${style}`).toBe(`ts1-lm${shape}`);
    }
    expect(['eclq8', 'ecli8', 'eclb8', 'eclo8', 'ecltt8'].map((font) => drawn.get(font))).toEqual([
      'ec-lmssq8',
      'ec-lmssqo8',
      'ec-lmssqbx8',
      'ec-lmssqbo8',
      'ec-lmtt8',
    ]);
    expect(drawn.size).toBe(2 * 23 * 14 + 14 + 5 + 1);
  });

  it('are never let through as a known difference', () => {
    const excused = (font: string) => KNOWN.some(([names]) => names.test(font));
    expect(
      standInFonts()
        .map(([name]) => name)
        .filter(excused),
    ).toEqual([]);
    expect(excused('cmtex9')).toBe(true);
  });

  it('are not made without the font of Latin Modern', () => {
    const files = tree();
    files.delete('fonts/tfm/public/lm/ec-lmr10.tfm');
    expect(() => standIns(files)).toThrow(/has no ec-lmr10 for ecrm1000/);
  });
});

describe('the comparison of metrics and outlines', () => {
  const VECTOR = '/Vector [ /.notdef /one /two /three ] def';
  const glyphs = { one: 500, two: 600, three: 700 };
  /** The files for one line of the font map. */
  function files(line: string, tfm: Buffer | null, more: Record<string, Buffer> = {}): Files {
    const font = line.split(' ')[0]!;
    return new Map([
      [FONT_MAP, Buffer.from(`${line}\n`)],
      ...(tfm ? [[`fonts/tfm/test/${font}.tfm`, tfm] as [string, Buffer]] : []),
      ['fonts/type1/test/font.pfb', type1Font({ glyphs })],
      ['fonts/enc/test/vector.enc', Buffer.from(VECTOR)],
      ...Object.entries(more),
    ]);
  }
  const line = (font: string, effect = '') =>
    `${font} Font " ${effect} Vector ReEncodeFont " <vector.enc <font.pfb`;
  const right = metric([500, 600, 700]);

  it('finds nothing where they fit, however the letters are slanted', () => {
    expect(wrongWidths(files(line('some10'), right))).toEqual({ compared: 1, wrong: [] });
    expect(wrongWidths(files(line('some10', '.167 SlantFont'), right)).wrong).toEqual([]);
    // Many outlines have whole numbers as widths.
    expect(wrongWidths(files(line('some10'), metric([500.4, 599.2, 700.9]))).wrong).toEqual([]);
  });

  it('names a font that is set with the metric of another one', () => {
    const { compared, wrong } = wrongWidths(files(line('some10'), metric([500, 612, 640])));
    expect(compared).toBe(1);
    expect(wrong).toEqual([
      'some10 is drawn by font.pfb, which has other widths than its metric for ' +
        '2 characters: three is 700 wide, not 640',
    ]);
  });

  it('counts on letters that the font map makes wider', () => {
    const wider = metric([600, 720, 840]);
    expect(wrongWidths(files(line('some10', '1.2 ExtendFont'), wider)).wrong).toEqual([]);
    expect(wrongWidths(files(line('some10', '1.2 ExtendFont'), right)).wrong).toHaveLength(1);
  });

  it('finds a character that nothing is drawn for', () => {
    const outlines = { 'fonts/type1/test/font.pfb': type1Font({ glyphs: { one: 500, two: 600 } }) };
    expect(wrongWidths(files(line('some10'), right, outlines)).wrong[0]).toMatch(
      /for 1 characters: three is 0 wide, not 700$/,
    );
  });

  it('reads the encoding of the font, or that of Adobe, when the map names none', () => {
    const plain = 'some10 Font <font.pfb';
    const builtIn = (encoding: string) => ({
      'fonts/type1/test/font.pfb': type1Font({ glyphs, encoding }),
    });
    const own = builtIn('256 array\ndup 1 /one put\ndup 2 /two put\ndup 3 /three put');
    expect(wrongWidths(files(plain, right, own))).toEqual({ compared: 1, wrong: [] });
    const other = builtIn('256 array\ndup 1 /two put\ndup 2 /two put\ndup 3 /three put');
    expect(wrongWidths(files(plain, right, other)).wrong).toHaveLength(1);
    const adobe = { 'fonts/enc/dvips/base/8a.enc': Buffer.from(VECTOR) };
    expect(wrongWidths(files(plain, right, adobe))).toEqual({ compared: 1, wrong: [] });
  });

  it('names what is missing, but no font that TeX cannot load', () => {
    const without = (path: string) => {
      const all = files(line('some10'), right);
      all.delete(path);
      return wrongWidths(all);
    };
    expect(without('fonts/type1/test/font.pfb').wrong).toEqual([
      'some10 has no outlines: font.pfb',
    ]);
    expect(without('fonts/enc/test/vector.enc').wrong).toEqual([
      'some10 has no encoding: vector.enc',
    ]);
    expect(wrongWidths(files(line('some10'), null))).toEqual({ compared: 0, wrong: [] });
  });

  it('names a font with two metrics, of which TeX takes the first', () => {
    const twice = files(line('some10'), right, { 'fonts/tfm/other/some10.tfm': right });
    expect(wrongWidths(twice).wrong).toEqual([
      'some10 has several metrics: fonts/tfm/test/some10.tfm, fonts/tfm/other/some10.tfm',
    ]);
  });

  it('lets fonts differ that differ in TeX Live, and no further', () => {
    // cmssdc10 may be off by 23 thousandths.
    expect(wrongWidths(files(line('cmssdc10'), metric([500, 620, 700]))).wrong).toEqual([]);
    expect(wrongWidths(files(line('cmssdc10'), metric([500, 630, 700]))).wrong).toHaveLength(1);
    expect(wrongWidths(files(line('cmssdc11'), metric([500, 620, 700]))).wrong).toHaveLength(1);
  });

  it('compares the size of an EC or TC font with its name', () => {
    const of = (font: string, points: number) =>
      wrongWidths(files(line(font), metric([500, 600, 700], points))).wrong;
    expect([...of('ecrm1000', 10), ...of('ecrm1095', 10.95), ...of('tcbx0500', 5)]).toEqual([]);
    expect(of('ecrm1000', 10.95)).toEqual(['ecrm1000 has the metric of a font of 10.95 points']);
    expect(of('tcbx0500', 10)).toEqual(['tcbx0500 has the metric of a font of 10.00 points']);
    // This number says something else.
    expect(of('ecxx10', 12)).toEqual([]);
  });

  it('names an EC or TC font that nothing draws', () => {
    const more = { 'fonts/tfm/test/ecci1000.tfm': right, 'fonts/tfm/test/other10.tfm': right };
    expect(wrongWidths(files(line('some10'), right, more)).wrong).toEqual([
      'ecci1000 has no line in the font map',
    ]);
  });

  it('is short in a log', () => {
    const names = Array.from({ length: 13 }, (_, i) => `font${i}`);
    expect(shortList(names.slice(0, 2))).toBe('\n    font0\n    font1');
    expect(shortList(names)).toMatch(/^\n {4}font0\n[^]*\n {4}font9\n {4}and 3 more$/);
  });
});
