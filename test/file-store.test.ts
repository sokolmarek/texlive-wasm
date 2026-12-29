import { describe, expect, it } from 'vitest';
import { FileStore, firstDifference, stillHolds } from '../src/core/file-store';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

/** A store with a heap of its own, and the calls of an engine in short. */
function engine() {
  const heap = { HEAPU8: new Uint8Array(65536) };
  const store = new FileStore(heap);
  let next = 1;
  return {
    store,
    file: (text: string, project = true) =>
      store.create(enc(text), project, () => store.allocFile(next++)),
    open: () => (store.allocFile(next), next++),
    write: (file: number, text: string, at: number) => {
      heap.HEAPU8.set(enc(text), 100);
      return store.write(file, 100, enc(text).length, at);
    },
    read: (file: number, length: number, at = 0) =>
      dec(heap.HEAPU8.slice(200, 200 + store.read(file, 200, length, at))),
  };
}

describe('files of an engine', () => {
  it('reads what the caller gave, and tells what the engine wrote apart', () => {
    const e = engine();
    const tex = e.file('hello');
    const sty = e.file('style', false);
    const log = e.open();
    e.write(log, 'one', 0);
    e.write(log, 'two', 3);
    expect(e.read(tex, 100)).toBe('hello');
    expect(e.read(sty, 3, 2)).toBe('yle');
    expect(e.read(log, 100)).toBe('onetwo');
    expect(e.store.output(tex)).toBeNull();
    expect(dec(e.store.output(log))).toBe('onetwo');
    expect(e.store.written).toBe(6);
  });

  it('never writes into the bytes of the caller', () => {
    const e = engine();
    const mine = enc('main text');
    const file = e.store.create(mine, true, () => e.store.allocFile(77));
    e.write(file, 'X', 0);
    expect(dec(mine)).toBe('main text');
    expect(dec(e.store.output(file))).toBe('Xain text');
  });

  it('goes back to a point, as often as wanted, whatever was written since', () => {
    const e = engine();
    const log = e.open();
    e.write(log, 'before', 0);
    const point = e.store.take();
    for (const after of [' first', ' other text']) {
      e.write(log, after, 6);
      e.write(log, 'B', 0);
      expect(dec(e.store.output(log))).toBe(`Before${after}`);
      e.store.putBack(point);
      expect(dec(e.store.output(log))).toBe('before');
    }
    // A file that did not exist then is gone.
    const late = e.open();
    e.write(late, 'x', 0);
    e.store.putBack(point);
    expect(e.store.output(late)).toBeNull();
  });

  it('makes a file longer with zeros, also where older bytes are left over', () => {
    const e = engine();
    const f = e.open();
    e.write(f, 'abcdef', 0);
    e.store.setSize(f, 2);
    e.store.setSize(f, 4);
    expect([...e.store.output(f)!]).toEqual([97, 98, 0, 0]);
  });

  it('knows how far a file was read, and forgets it with the point', () => {
    const e = engine();
    const f = e.file('0123456789');
    expect(e.store.seenUpTo(f)).toBeNull();
    e.read(f, 4);
    const point = e.store.take();
    expect(point.seen.get(f)).toEqual({ upTo: 4, end: false });
    e.read(f, 4, 6);
    expect(e.store.take().seen.get(f)).toEqual({ upTo: 10, end: true });
    e.store.putBack(point);
    expect(e.store.seenUpTo(f)).toBe(4);
  });

  it('knows that the length of a JPEG file counts from the first byte on', () => {
    const e = engine();
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const file = e.store.create(picture, true, () => e.store.allocFile(9));
    e.store.read(file, 200, 4, 0);
    const seen = e.store.take().seen.get(file)!;
    expect(seen).toEqual({ upTo: 4, end: true });
    // The header is the same, but there is more of the picture now.
    expect(stillHolds(seen, { at: 6, sameLength: false })).toBe(false);
    expect(stillHolds(seen, { at: 6, sameLength: true })).toBe(true);
  });

  it('counts the size as seen only when the document asks for it', () => {
    const e = engine();
    const f = e.file('0123456789');
    e.store.getSize(f);
    expect(e.store.seenUpTo(f)).toBeNull();
    e.store.sizeAsked = 1;
    e.store.getSize(f);
    expect(e.store.take().seen.get(f)).toEqual({ upTo: 0, end: true });
  });

  it('knows a test for existence, except where LaTeX compares two sizes', () => {
    const e = engine();
    const f = e.file('0123456789');
    e.store.sizeAsked = 2;
    e.store.getSize(f);
    expect(e.store.seenUpTo(f)).toBeNull();
    e.store.rivals.add(f);
    e.store.getSize(f);
    expect(e.store.take().seen.get(f)).toEqual({ upTo: 0, end: true });
  });

  it('ends one read at a stop, and gives everything all the same', () => {
    const e = engine();
    const f = e.file('0123456789');
    e.store.stopAt(f, 4);
    expect([e.read(f, 8), e.read(f, 8, 4)]).toEqual(['0123', '456789']);
    e.store.forgetStops();
    expect(e.read(f, 8)).toBe('01234567');
  });
});

describe('what an edit leaves valid', () => {
  it('finds the first difference, at any offset and alignment', () => {
    const a = enc('the quick brown fox jumps');
    for (const shift of [0, 1, 4]) {
      const moved = new Uint8Array(a.length + shift).subarray(shift);
      moved.set(a);
      expect(firstDifference(a, moved)).toBe(-1);
      for (let i = 0; i < a.length; i++) {
        moved[i]! ^= 1;
        expect(firstDifference(a, moved)).toBe(i);
        moved[i]! ^= 1;
      }
    }
    expect(firstDifference(a, a.slice(0, 9))).toBe(9);
    expect(firstDifference(enc(''), a)).toBe(0);
  });

  it('holds until the edit, and past the end only if the end was not seen', () => {
    const seen = { upTo: 10, end: false };
    expect(stillHolds(seen, { at: 10, sameLength: false })).toBe(true);
    expect(stillHolds(seen, { at: 9, sameLength: true })).toBe(false);
    expect(stillHolds({ upTo: 10, end: true }, { at: 10, sameLength: false })).toBe(false);
    expect(stillHolds({ upTo: 0, end: true }, { at: 5, sameLength: true })).toBe(true);
  });
});
