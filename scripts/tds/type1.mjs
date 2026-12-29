// Reads the widths and the encoding of a Type 1 font.
//
// No side effects, so the tests can import it.

/** The bytes of a PFB file without the headers of its segments. A PFA file has none. */
function withoutSegments(font) {
  if (font[0] !== 0x80) return font;
  const parts = [];
  for (let at = 0; font[at] === 0x80 && font[at + 1] !== 3; ) {
    const end = at + 6 + font.readUInt32LE(at + 2);
    parts.push(font.subarray(at + 6, end));
    at = end;
  }
  return Buffer.concat(parts);
}

/** Undoes the encryption of the Type 1 format, and drops the random bytes in front. */
function decrypted(bytes, key, skip) {
  const plain = Buffer.alloc(bytes.length);
  let r = key;
  for (let i = 0; i < bytes.length; i++) {
    plain[i] = bytes[i] ^ (r >> 8);
    r = ((bytes[i] + r) * 52845 + 22719) & 0xffff;
  }
  return plain.subarray(skip);
}

/** The part behind `eexec`, which is in bytes or in hexadecimal digits. */
function privatePart(font) {
  const start = font.indexOf('eexec');
  if (start < 0) throw new Error('not a Type 1 font');
  let from = start + 5;
  while (from < font.length && [9, 10, 13, 32].includes(font[from])) from++;
  const bytes = font.subarray(from);
  if (!/^[0-9a-f\s]{8}/i.test(bytes.toString('latin1', 0, 8))) return decrypted(bytes, 55665, 4);
  const digits = bytes.toString('latin1').replace(/[^0-9a-f]/gi, '');
  return decrypted(Buffer.from(digits, 'hex'), 55665, 4);
}

const HSBW = 13;
const CALL_SUBROUTINE = 10;
const ESCAPE = 12;
const SBW = 7;
const DIVIDE = 12;

/** The width that a glyph program sets, which it does before it draws anything. */
function widthOf(program, subroutines, stack = [], depth = 0) {
  for (let at = 0; at < program.length; at++) {
    const byte = program[at];
    if (byte >= 32) {
      if (byte < 247) stack.push(byte - 139);
      else if (byte < 251) stack.push((byte - 247) * 256 + program[++at] + 108);
      else if (byte < 255) stack.push(-(byte - 251) * 256 - program[++at] - 108);
      else {
        stack.push(program.readInt32BE(at + 1));
        at += 4;
      }
    } else if (byte === HSBW) return stack.at(-1);
    else if (byte === ESCAPE && program[at + 1] === SBW) return stack.at(-2);
    else if (byte === ESCAPE && program[at + 1] === DIVIDE) {
      const divisor = stack.pop();
      stack.push(stack.pop() / divisor);
      at++;
    } else if (byte === CALL_SUBROUTINE && depth < 10) {
      const called = subroutines.get(stack.pop());
      const width = called && widthOf(called(), subroutines, stack, depth + 1);
      if (width !== undefined) return width;
    } else {
      // Drawing, or the end of a subroutine.
      break;
    }
  }
  return undefined;
}

/**
 * The widths of the glyphs by name, in thousandths of the size of the font, and the
 * encoding that the font comes with: glyph names by position, or null for the one of Adobe.
 */
export function readType1(file) {
  const font = withoutSegments(file);
  const header = font.toString('latin1', 0, Math.max(0, font.indexOf('eexec')));
  const body = privatePart(font);
  const text = body.toString('latin1');
  const random = Number(/\/lenIV\s+(\d+)/.exec(text)?.[1] ?? 4);
  const scale = Number(/\/FontMatrix\s*\[\s*(\S+)/.exec(header)?.[1] ?? 0.001) * 1000;

  // Each program is binary, and its length stands before it, so nothing in it is searched.
  const glyphsAt = text.indexOf('/CharStrings');
  const programs = (pattern, from, to) => {
    const found = [];
    pattern.lastIndex = from;
    for (let m; (m = pattern.exec(text)) && m.index < to; ) {
      const start = pattern.lastIndex;
      const end = start + Number(m[2]);
      found.push([m[1], () => decrypted(body.subarray(start, end), 4330, random)]);
      pattern.lastIndex = end;
    }
    return found;
  };
  const subroutines = new Map(
    programs(/dup\s+(\d+)\s+(\d+)\s+\S+ /g, Math.max(0, text.indexOf('/Subrs')), glyphsAt).map(
      ([index, program]) => [Number(index), program],
    ),
  );
  const widths = new Map();
  for (const [name, program] of programs(
    /\/(\S+)\s+(\d+)\s+\S+ /g,
    glyphsAt + '/CharStrings'.length,
    text.length,
  )) {
    const width = widthOf(program(), subroutines);
    if (width !== undefined && !widths.has(name)) widths.set(name, width * scale);
  }

  if (/\/Encoding\s+StandardEncoding\s+def/.test(header)) return { widths, encoding: null };
  const encoding = [];
  for (const [, base, code, name] of header.matchAll(
    /\bdup\s+(?:(\d+)#)?([0-9a-fA-F]+)\s*\/(\S+)\s+put/g,
  )) {
    encoding[parseInt(code, Number(base ?? 10))] = name;
  }
  return { widths, encoding };
}
