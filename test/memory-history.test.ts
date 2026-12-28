import { describe, expect, it } from 'vitest';
import { MemoryHistory, type MemoryPoint } from '../src/core/memory-history';
import { createRestoreEngine } from './restore-engine';

const PAGE = 4096;
/** Pages that the engine of the test uses for itself, and the last one it may touch. */
const FIRST = 10;
const LAST = 39;

describe('copies of the memory', () => {
  it('puts back any copy that was kept, in any order', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * n);
    };
    const engine = createRestoreEngine();
    const heap = engine.HEAPU8;
    const history = new MemoryHistory(engine);
    const used = () => heap.slice(FIRST * PAGE, (LAST + 1) * PAGE);
    let kept: { point: MemoryPoint; bytes: Uint8Array }[] = [];
    for (let step = 0; step < 400; step++) {
      // Few different contents, so that pages often look like an earlier one again.
      for (let i = random(6); i >= 0; i--) {
        const page = FIRST + random(LAST - FIRST + 1);
        heap.fill(random(4), page * PAGE, (page + 1) * PAGE);
        if (random(2)) heap[page * PAGE + random(PAGE)] = random(256);
      }
      const what = random(5);
      if (what < 2) kept.push({ point: history.take(), bytes: used() });
      else if (what === 2 && kept.length) {
        const { point, bytes } = kept[random(kept.length)]!;
        history.putBack(point);
        expect(Buffer.compare(used(), bytes)).toBe(0);
      } else if (what === 3) {
        kept = kept.filter(() => random(3));
        history.keepOnly(kept.map((k) => k.point));
      }
    }
    for (const { point, bytes } of kept) {
      history.putBack(point);
      expect(Buffer.compare(used(), bytes)).toBe(0);
    }
    history.keepOnly([]);
    expect(history.size).toBe(0);
  });

  it('keeps a page once, however many copies hold it', () => {
    const engine = createRestoreEngine();
    const history = new MemoryHistory(engine);
    engine.HEAPU8.fill(1, FIRST * PAGE, (FIRST + 8) * PAGE);
    history.take();
    const size = history.size;
    engine.HEAPU8[FIRST * PAGE] = 2;
    history.take();
    expect(history.size).toBe(size + PAGE);
  });
});
