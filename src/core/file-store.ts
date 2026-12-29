/**
 * The files of an engine, whose bytes stay on the JavaScript side: the handler
 * of the backends in engine/scripts/wasmfs-lazy.c.
 *
 * Files of the TeX tree are only read. Files of the project are also written,
 * put back to an earlier state, and watched: a restore point holds for as long
 * as everything the engine had read until then is still the same.
 */

export interface HeapAccess {
  readonly HEAPU8: Uint8Array;
}

/** How much of a file the engine has seen. */
export interface Seen {
  /** Everything before this offset was read. */
  upTo: number;
  /** Its end was reached too, so its length matters. */
  end: boolean;
}

interface ProjectFile {
  /** May be longer than the file, so that appending does not copy each time. */
  bytes: Uint8Array;
  size: number;
  /** Up to here the bytes belong to a saved state too, or to the caller. */
  frozen: number;
  /** As the caller gave it. The engine has not written to it. */
  input: boolean;
}

export interface FilesPoint {
  readonly files: ReadonlyMap<number, Readonly<ProjectFile>>;
  readonly seen: ReadonlyMap<number, Seen>;
}

const EMPTY = new Uint8Array(0);

const isJpeg = (bytes: Uint8Array): boolean => bytes[0] === 0xff && bytes[1] === 0xd8;

export class FileStore {
  private readonly tree = new Map<number, Uint8Array>();
  private project = new Map<number, ProjectFile>();
  private seen = new Map<number, Seen>();
  private readonly stops = new Map<number, number>();
  /** What the file that is being created will hold. */
  private pending: { bytes: Uint8Array; project: boolean } | null = null;
  private created = 0;
  /** Every byte the engine wrote, to stop one that never ends. */
  written = 0;
  /** While somebody asks for the size of a file: 1 if it reaches the document, 2 if
   *  LaTeX only tests whether the file is there. */
  sizeAsked = 0;
  /** Files whose size decides which one LaTeX takes: it compares a and a.tex. */
  readonly rivals = new Set<number>();

  constructor(private readonly heap: HeapAccess) {}

  /** Runs `touch`, which creates one file in the engine, with this content. */
  create(bytes: Uint8Array, project: boolean, touch: () => void): number {
    this.pending = { bytes, project };
    this.created = 0;
    try {
      touch();
    } finally {
      this.pending = null;
    }
    return this.created;
  }

  /** Gives a file of the project new content, unless the engine wrote to it. */
  replaceInput(file: number, bytes: Uint8Array): void {
    if (this.project.get(file)?.input) this.project.set(file, asInput(bytes));
  }

  /** Lets one read of the file end at `offset`, with fewer bytes than asked for. A
   *  small file is in the engine as a whole otherwise, as soon as it is open. */
  stopAt(file: number, offset: number): void {
    this.stops.set(file, offset);
  }

  forgetStops(): void {
    this.stops.clear();
  }

  /** How far the engine has read the file, or null if it has not opened it. */
  seenUpTo(file: number): number | null {
    return this.seen.get(file)?.upTo ?? null;
  }

  /** What the file holds now, as a view, or null if it is still the caller's. */
  output(file: number): Uint8Array | null {
    const f = this.project.get(file);
    return f && !f.input ? f.bytes.subarray(0, f.size) : null;
  }

  take(): FilesPoint {
    const files = new Map<number, ProjectFile>();
    for (const [id, f] of this.project) {
      f.frozen = Math.max(f.frozen, f.size);
      files.set(id, { ...f });
    }
    const seen = new Map<number, Seen>();
    for (const [id, s] of this.seen) seen.set(id, { ...s });
    return { files, seen };
  }

  putBack(point: FilesPoint): void {
    this.project = new Map();
    for (const [id, f] of point.files) this.project.set(id, { ...f, frozen: f.size });
    this.seen = new Map();
    for (const [id, s] of point.seen) this.seen.set(id, { ...s });
  }

  // ----- what the engine calls -------------------------------------------------

  allocFile(file: number): void {
    const p = this.pending;
    if (p && !p.project) this.tree.set(file, p.bytes);
    else
      this.project.set(
        file,
        p ? asInput(p.bytes) : { bytes: EMPTY, size: 0, frozen: 0, input: false },
      );
    this.pending = null;
    this.created = file;
  }

  freeFile(file: number): void {
    this.tree.delete(file);
    this.project.delete(file);
  }

  getSize(file: number): number {
    const f = this.project.get(file);
    if (f?.input && (this.sizeAsked === 1 || (this.sizeAsked === 2 && this.rivals.has(file)))) {
      this.look(file, f, 0, true);
    }
    return f?.size ?? this.tree.get(file)?.length ?? 0;
  }

  read(file: number, buffer: number, length: number, offset: number): number {
    let bytes = this.tree.get(file);
    if (!bytes) {
      const f = this.project.get(file);
      if (!f) return 0;
      bytes = f.bytes.subarray(0, f.size);
      const stop = this.stops.get(file);
      if (stop !== undefined && offset < stop) length = Math.min(length, stop - offset);
      // Whoever read the last byte may also know that it was the last one. And pdfTeX
      // asks for the length of a JPEG file when it opens it, but copies that many bytes
      // only when the page with the picture is done.
      const end = offset + length >= f.size || isJpeg(bytes);
      if (f.input) this.look(file, f, offset + length, end);
    }
    if (offset >= bytes.length) return 0;
    const n = Math.min(length, bytes.length - offset);
    this.heap.HEAPU8.set(bytes.subarray(offset, offset + n), buffer);
    return n;
  }

  write(file: number, buffer: number, length: number, offset: number): number {
    const f = this.writable(file, offset, offset + length);
    f.bytes.set(this.heap.HEAPU8.subarray(buffer, buffer + length), offset);
    f.size = Math.max(f.size, offset + length);
    this.written += length;
    return length;
  }

  setSize(file: number, size: number): number {
    const f = this.writable(file, Math.min(size, this.getSize(file)), size);
    // What a file is made longer by reads as zeros.
    if (size > f.size) f.bytes.fill(0, f.size, size);
    f.size = size;
    return 0;
  }

  private look(file: number, { size }: ProjectFile, upTo: number, end: boolean): void {
    let s = this.seen.get(file);
    if (!s) this.seen.set(file, (s = { upTo: 0, end: false }));
    s.upTo = Math.max(s.upTo, Math.min(size, upTo));
    s.end ||= end;
  }

  /** The file, with room up to `end`, and nobody else's bytes from `from` on. */
  private writable(file: number, from: number, end: number): ProjectFile {
    let f = this.project.get(file);
    if (!f) {
      // A file of the tree, which the engine should not write to but may (ls-R).
      const bytes = this.tree.get(file) ?? EMPTY;
      this.tree.delete(file);
      this.project.set(file, (f = asInput(bytes)));
    }
    if (from < f.frozen || end > f.bytes.length) {
      const more = new Uint8Array(
        end > f.bytes.length ? Math.max(end, 2 * f.bytes.length, 4096) : f.bytes.length,
      );
      more.set(f.bytes.subarray(0, Math.min(f.size, more.length)));
      f.bytes = more;
      f.frozen = 0;
    }
    f.input = false;
    return f;
  }
}

/** What became of a file since the last run. */
export interface Change {
  /** The first byte that differs, or -1. */
  at: number;
  /** Whether it is as long as it was. */
  sameLength: boolean;
}

/** Whether what was seen of a file is the same in its new content. */
export const stillHolds = (seen: Readonly<Seen>, { at, sameLength }: Change): boolean =>
  (at < 0 || at >= seen.upTo) && (sameLength || !seen.end);

/** The first byte that differs, or -1. */
export function firstDifference(a: Uint8Array, b: Uint8Array): number {
  if (a === b) return -1;
  const length = Math.min(a.length, b.length);
  let i = 0;
  // Pictures make a project large, and all of it is compared before each run.
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const words = length >> 2;
    const x = new Int32Array(a.buffer, a.byteOffset, words);
    const y = new Int32Array(b.buffer, b.byteOffset, words);
    while (i < words && x[i] === y[i]) i++;
    i *= 4;
  }
  for (; i < length; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : length;
}

const asInput = (bytes: Uint8Array): ProjectFile => ({
  bytes,
  size: bytes.length,
  frozen: bytes.length,
  input: true,
});
