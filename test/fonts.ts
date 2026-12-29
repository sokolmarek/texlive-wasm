/** Small Type 1 fonts and their metrics for the tests, as TeX has them. */

// @ts-expect-error plain JavaScript without types
import * as tfmModule from '../scripts/tds/tfm.mjs';

const makeTfm = tfmModule.makeTfm as (afm: object, encoding: string[], options: object) => Buffer;

/** Operators of glyph programs. */
export const OP = { callsubr: [10], return: [11], hsbw: [13], endchar: [14], div: [12, 12] };
export const SBW = [12, 7];

/** A number in a glyph program. */
export function num(value: number): number[] {
  if (Math.abs(value) <= 107) return [value + 139];
  if (Math.abs(value) <= 1131) {
    const rest = Math.abs(value) - 108;
    return [(value > 0 ? 247 : 251) + (rest >> 8), rest & 255];
  }
  return [255, (value >> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The program of a glyph that only has a width. */
export const wide = (width: number) => [...num(0), ...num(width), ...OP.hsbw, ...OP.endchar];

function encrypted(plain: Buffer, key: number, random: number): Buffer {
  const bytes = Buffer.concat([Buffer.alloc(random, 'x'), plain]);
  let r = key;
  return bytes.map((byte) => {
    const cipher = byte ^ (r >> 8);
    r = ((cipher + r) * 52845 + 22719) & 0xffff;
    return cipher;
  }) as Buffer;
}

export interface Type1Spec {
  /** The program of each glyph, or its width. */
  glyphs: Record<string, number | number[]>;
  subroutines?: Record<number, number[]>;
  /** The lines behind /Encoding. */
  encoding?: string;
  matrix?: string;
  /** Random bytes in front of each program, when they are not the usual four. */
  random?: number;
  format?: 'pfb' | 'hexadecimal';
}

/** A font file with these glyphs, encrypted as the format asks for. */
export function type1Font(spec: Type1Spec): Buffer {
  const random = spec.random ?? 4;
  const program = (name: string, code: number[], end: string) => {
    const bytes = encrypted(Buffer.from(code), 4330, random);
    return [Buffer.from(`${name} ${bytes.length} RD `), bytes, Buffer.from(` ${end}\n`)];
  };
  const subroutines = Object.entries(spec.subroutines ?? {});
  const body = Buffer.concat([
    Buffer.from('dup /Private 8 dict dup begin\n'),
    Buffer.from(spec.random === undefined ? '' : `/lenIV ${random} def\n`),
    Buffer.from(`/Subrs ${subroutines.length} array\n`),
    ...subroutines.flatMap(([index, code]) => program(`dup ${index}`, code, 'NP')),
    Buffer.from(`2 index /CharStrings ${Object.keys(spec.glyphs).length} dict dup begin\n`),
    ...Object.entries(spec.glyphs).flatMap(([name, code]) =>
      program(`/${name}`, typeof code === 'number' ? wide(code) : code, 'ND'),
    ),
    Buffer.from('end\nend\n'),
  ]);
  const header = Buffer.from(
    `%!PS-AdobeFont-1.0: Test\n/FontMatrix [${spec.matrix ?? '0.001 0 0 0.001 0 0'}] readonly def\n` +
      `/Encoding ${spec.encoding ?? 'StandardEncoding def'}\ncurrentfile eexec\n`,
  );
  const secret = encrypted(body, 55665, 4);
  if (spec.format === 'hexadecimal') {
    const lines = secret.toString('hex').match(/.{1,64}/g)!;
    return Buffer.concat([header, Buffer.from(`${lines.join('\n')}\n`)]);
  }
  const segment = (type: number, bytes: Buffer) => {
    const start = Buffer.from([0x80, type, 0, 0, 0, 0]);
    start.writeUInt32LE(bytes.length, 2);
    return Buffer.concat([start, bytes]);
  };
  return Buffer.concat([segment(1, header), segment(2, secret), Buffer.from([0x80, 3])]);
}

/** The metric of a font of `points`, with these widths behind each other from 1 on. */
export function metric(widths: number[], points = 10): Buffer {
  const chars = new Map<string, object>(
    widths.map((width, i) => [`g${i + 1}`, { width, height: 100, depth: 0, right: width }]),
  );
  chars.set('space', { width: 300, height: 0, depth: 0, right: 0 });
  const encoding = ['.notdef', ...widths.map((_, i) => `g${i + 1}`)];
  const afm = { chars, kerns: new Map(), angle: 0, xHeight: 430 };
  const tfm = makeTfm(afm, encoding, { scheme: 'TEST' });
  tfm.writeInt32BE(Math.round(points * 2 ** 20), 28);
  return tfm;
}
