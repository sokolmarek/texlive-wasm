/**
 * Copies of the memory of a running engine, to go back to.
 *
 * A copy keeps only the pages that no earlier copy holds already, so a point in
 * the middle of a long document costs a few megabytes and not the whole heap.
 * Which pages changed is found by comparing hashes that the engine computes
 * itself (engine/scripts/restore-points.c).
 */

const PAGE = 4096;
/** Pages hashed in one call; the engine has room for this many results. */
const BATCH = 512;
/** Pages are stored in blocks of this many. */
const BLOCK = 256;

export interface MemoryAccess {
  readonly HEAPU8: Uint8Array;
  _texlive_hash_buffer(): number;
  _texlive_hash_pages(start: number, count: number): void;
  /** Three ranges of addresses, [from, to) each, where the engine has not been yet. */
  _texlive_unused(): number;
}

/** One copy: for every page of the memory, where its content is kept. */
export interface MemoryPoint {
  readonly slots: Uint32Array;
}

export class MemoryHistory {
  private readonly blocks: Uint8Array[] = [];
  /** Two words per slot. Slot 0 is the page of zeros, whose hash is 0. */
  private hashes = new Int32Array(2 * BLOCK);
  private slots = 1;
  private free: number[] = [];
  /** What the memory held when it was last copied or put back. */
  private current: Uint32Array = new Uint32Array(0);
  private readonly unused: [from: number, to: number][] = [
    [0, Infinity],
    [0, Infinity],
    [0, Infinity],
  ];

  constructor(private readonly memory: MemoryAccess) {}

  /** Bytes the copies take. */
  get size(): number {
    return (this.slots - 1 - this.free.length) * PAGE;
  }

  /** Copies the memory as it is now. */
  take(): MemoryPoint {
    const heap = this.memory.HEAPU8;
    const count = heap.length / PAGE;
    const slots = new Uint32Array(count);
    slots.set(this.current.subarray(0, count));
    const known = this.hashes;
    this.eachHash(count, (page, low, high) => {
      const slot = slots[page]!;
      if (known[2 * slot] === low && known[2 * slot + 1] === high) return;
      slots[page] = low === 0 && high === 0 ? 0 : -1 >>> 0;
    });
    // Stored in a second round, because it may replace the table of hashes.
    const changed: number[] = [];
    for (let page = 0; page < count; page++) if (slots[page] === -1 >>> 0) changed.push(page);
    for (const page of changed) {
      slots[page] = this.store(heap.subarray(page * PAGE, (page + 1) * PAGE));
    }
    this.rehash(changed, slots);
    this.current = slots;
    return { slots };
  }

  /** Makes the memory what it was. Memory that was added since then becomes zero. */
  putBack(point: MemoryPoint): void {
    const heap = this.memory.HEAPU8;
    const { slots } = point;
    const known = this.hashes;
    const count = heap.length / PAGE;
    const changed: number[] = [];
    this.eachHash(count, (page, low, high) => {
      const slot = slots[page] ?? 0;
      if (known[2 * slot] !== low || known[2 * slot + 1] !== high) changed.push(page);
    });
    for (const page of changed) {
      const slot = slots[page] ?? 0;
      if (slot) heap.set(this.page(slot), page * PAGE);
      else heap.fill(0, page * PAGE, (page + 1) * PAGE);
    }
    this.current = slots;
  }

  /** Frees what none of these copies needs. */
  keepOnly(points: Iterable<MemoryPoint>): void {
    const used = new Uint8Array(this.slots);
    used[0] = 1;
    for (const { slots } of points) for (const slot of slots) used[slot] = 1;
    // The table of the current state may name pages that are gone now. They would
    // be taken for known although their place holds something else by then.
    const current = this.current.slice();
    for (let page = 0; page < current.length; page++) if (!used[current[page]!]) current[page] = 0;
    this.current = current;
    this.free = [];
    for (let slot = this.slots - 1; slot > 0; slot--) if (!used[slot]) this.free.push(slot);
    while (this.slots > 1 && !used[this.slots - 1]) this.slots--;
    this.free = this.free.filter((slot) => slot < this.slots);
    this.blocks.length = Math.min(this.blocks.length, Math.ceil(this.slots / BLOCK));
  }

  private page(slot: number): Uint8Array {
    const at = (slot % BLOCK) * PAGE;
    return this.blocks[Math.floor(slot / BLOCK)]!.subarray(at, at + PAGE);
  }

  private store(bytes: Uint8Array): number {
    const slot = this.free.pop() ?? this.slots++;
    const block = Math.floor(slot / BLOCK);
    while (this.blocks.length <= block) this.blocks.push(new Uint8Array(BLOCK * PAGE));
    if (this.hashes.length < 2 * this.slots) {
      const more = new Int32Array(2 * this.hashes.length);
      more.set(this.hashes);
      this.hashes = more;
    }
    this.page(slot).set(bytes);
    return slot;
  }

  /** Notes the hashes of pages that were just stored. */
  private rehash(pages: number[], slots: Uint32Array): void {
    for (let i = 0; i < pages.length; ) {
      let n = 1;
      while (n < BATCH && pages[i + n] === pages[i]! + n) n++;
      const at = this.hash(pages[i]!, n);
      for (let k = 0; k < n; k++) {
        const slot = slots[pages[i + k]!]!;
        this.hashes[2 * slot] = at[2 * k]!;
        this.hashes[2 * slot + 1] = at[2 * k + 1]!;
      }
      i += n;
    }
  }

  private hash(first: number, count: number): Int32Array {
    this.memory._texlive_hash_pages(first * PAGE, count);
    return new Int32Array(this.memory.HEAPU8.buffer, this.memory._texlive_hash_buffer(), 2 * count);
  }

  private eachHash(count: number, see: (page: number, low: number, high: number) => void): void {
    let first = 0;
    for (const [from, to] of [...this.untouched(), [count, count] as const]) {
      const end = Math.min(from, count);
      for (let n: number; first < end; first += n) {
        n = Math.min(BATCH, end - first);
        const at = this.hash(first, n);
        for (let k = 0; k < n; k++) see(first + k, at[2 * k]!, at[2 * k + 1]!);
      }
      first = Math.max(first, to);
    }
  }

  /**
   * Whole pages that held zeros at all times, because no run ever got there. Most of
   * the memory is that, and leaving it out makes a copy several times cheaper.
   */
  private untouched(): [from: number, to: number][] {
    const at = this.memory._texlive_unused() >>> 2;
    const words = new Uint32Array(this.memory.HEAPU8.buffer);
    const now: [number, number][] = [];
    for (const [i, known] of this.unused.entries()) {
      const from = Math.ceil(words[at + 2 * i]! / PAGE);
      const to = Math.floor(words[at + 2 * i + 1]! / PAGE);
      if (from >= to) continue; // The table is not there yet.
      known[0] = Math.max(known[0], from);
      known[1] = Math.min(known[1], to);
      if (known[0] < known[1]) now.push([known[0], known[1]]);
    }
    return now.sort((a, b) => a[0] - b[0]);
  }
}
