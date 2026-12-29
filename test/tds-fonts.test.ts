import { describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as fontsModule from '../scripts/tds/fonts.mjs';
// @ts-expect-error plain JavaScript without types
import * as tfmModule from '../scripts/tds/tfm.mjs';
import { metric } from './fonts';

type Files = Map<string, Buffer>;

const { FONT_MAP } = fontsModule as { FONT_MAP: string };
const standInFonts = fontsModule.standInFonts as () => [string, string, number][];
const standIns = fontsModule.standIns as (
  tree: { get(path: string): Buffer | undefined },
  placeOf?: (font: string) => string | undefined,
) => { files: Files; mapLines: string[] };
const tfmSize = tfmModule.tfmSize as (tfm: Buffer) => number;
const tfmWidths = tfmModule.tfmWidths as (tfm: Buffer) => Map<number, number>;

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

  it('are not made without the font of Latin Modern', () => {
    const files = tree();
    files.delete('fonts/tfm/public/lm/ec-lmr10.tfm');
    expect(() => standIns(files)).toThrow(/has no ec-lmr10 for ecrm1000/);
  });
});
