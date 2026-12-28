/**
 * One engine that runs again and again, and only does what an edit made necessary.
 *
 * A TeX program cannot run twice in one instance, because its variables keep what
 * the first run left. Here the memory is put back instead: to the state before the
 * first command, or to a restore point in the middle of the document when
 * everything that was read until there is still the same. The run then goes on
 * from that point, and its results are those of a run from the start.
 */

import { FileStore, firstDifference, stillHolds, type FilesPoint } from './file-store';
import { MemoryHistory, type MemoryAccess, type MemoryPoint } from './memory-history';

interface SessionFS {
  mkdir(path: string): void;
  chdir(path: string): void;
  readdir(path: string): string[];
  stat(path: string): { mode: number; ino: number };
}

export interface SessionModule extends MemoryAccess {
  readonly FS: SessionFS;
  callMain(args: string[]): number;
  stringToUTF8(text: string, to: number, max: number): void;
  stackSave(): number;
  stackRestore(stack: number): void;
  _malloc(size: number): number;
  _free(at: number): void;
  _texlive_mount_lazy(): number;
  _texlive_mount(path: number): number;
  _texlive_touch(path: number): number;
  _texlive_resume(): void;
  texliveLazyBackend?: unknown;
  texliveCheckpoint?: (stack: number) => number;
  texliveSizeMatters?: (yes: number) => void;
}

/** Whether this artifact was built with restore points. */
export const canResume = (m: object): m is SessionModule =>
  ['_texlive_resume', '_texlive_mount', '_texlive_hash_pages', 'stackRestore'].every(
    (name) => typeof (m as Record<string, unknown>)[name] === 'function',
  );

interface Point {
  memory: MemoryPoint;
  files: FilesPoint;
  stack: number;
  /** How far the document was, in milliseconds of work. */
  at: number;
  out: [string, string];
}

export interface SessionOptions {
  /** Memory that the restore points may take. 0 turns them off. */
  maxBytes?: number;
  /** Aim at one restore point per this many milliseconds. */
  gapMs?: number;
}

export interface SessionRun {
  args: string[];
  /** Everything in the folder of the project, by relative path. */
  files: ReadonlyMap<string, Uint8Array>;
  cwd?: string;
  /** Stops an engine that has written this many bytes. */
  maxOutput?: number;
}

export interface SessionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** What the run wrote, by relative path, without files that are as they were. */
  outputs: Map<string, Uint8Array>;
  /** The share of the work, 0 to 1, that did not have to be done again. */
  reused: number;
}

/** A copy may take this share of the time between two of them. */
const SHARE = 1 / 15;
const MAX_POINTS = 64;
/** How often the engine stops for a moment, so that the worker can hear a cancel(). */
const PAUSE_MS = 100;
/** Thrown through the engine to stop it. Its state stays in the memory. */
const PAUSE = Symbol('pause');
/** Commands of TeX between two looks at the clock, a fraction of a millisecond. */
const POLL = 200;
/** How close before an edit a point is wanted, in bytes: about a paragraph. */
const CLOSE = 3000;

export class OutputLimitError extends Error {
  override name = 'EngineOutputLimitError';
}

export class CancelledError extends Error {
  override name = 'EngineCancelledError';
}

/** Lets everything that waits in the event loop happen. */
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });
}

export class Session {
  /** What the engine printed. The caller's `print` hooks write to it. */
  stdout = '';
  stderr = '';

  private readonly files: FileStore;
  private readonly memory: MemoryHistory;
  private base: Point | null = null;
  private points: Point[] = [];
  /** What has to be equal for any point to hold: arguments and names of files. */
  private key = '';
  private readonly ids = new Map<string, number>();
  private inputs: ReadonlyMap<string, Uint8Array> = new Map();
  /** Where files differ from the last run, by file. The next edit is likely there too. */
  private readonly edits = new Map<number, number>();
  private began = 0;
  private nextAt = 0;
  private maxOutput = Infinity;
  private pauseAt = 0;
  private pausedAt = 0;
  private cancelled = false;

  constructor(
    private readonly module: SessionModule,
    private readonly options: SessionOptions = {},
  ) {
    this.files = new FileStore(module);
    this.memory = new MemoryHistory(module);
    const files = this.files;
    module.texliveLazyBackend = {
      allocFile: (f: number) => files.allocFile(f),
      freeFile: (f: number) => files.freeFile(f),
      getSize: (f: number) => files.getSize(f),
      setSize: (f: number, size: number) => files.setSize(f, size),
      read: (f: number, to: number, n: number, at: number) => files.read(f, to, n, at),
      write: (f: number, from: number, n: number, at: number) => {
        if (files.written > this.maxOutput) {
          throw new OutputLimitError(`the engine wrote more than ${this.maxOutput} bytes`);
        }
        return files.write(f, from, n, at);
      },
    };
    module.texliveCheckpoint = (stack) => this.offer(stack);
    module.texliveSizeMatters = (yes) => void (files.sizeMatters = yes !== 0);
  }

  /** Stops the run at its next pause. What it did until then is not lost. */
  cancel(): void {
    this.cancelled = true;
  }

  /** Bytes that the restore points take now. */
  get size(): number {
    return this.memory.size;
  }

  /** Lays out the TeX tree. To be called once, before the first run. */
  mount(tree: Iterable<[path: string, bytes: Uint8Array]>): void {
    const { module: m } = this;
    if (m._texlive_mount_lazy() !== 0) throw new Error('texlive-wasm: could not mount /texmf-dist');
    if (this.withPath('/project', (p) => m._texlive_mount(p)) !== 0) {
      throw new Error('texlive-wasm: could not mount /project');
    }
    const known = new Set(['/', '/texmf-dist']);
    for (const [path, bytes] of tree) this.create(`/texmf-dist/${path}`, bytes, false, known);
    this.base = this.copy(0, m.stackSave());
  }

  async run({
    args,
    files,
    cwd = '/project',
    maxOutput = Infinity,
  }: SessionRun): Promise<SessionResult> {
    if (!this.base) throw new Error('texlive-wasm: mount() comes before run()');
    const { module: m } = this;
    const key = JSON.stringify([args, cwd, [...files.keys()].sort()]);
    let from = this.base;
    if (key === this.key) {
      for (const point of this.points) {
        if (!this.holds(point, files)) break;
        from = point;
      }
    }
    const total = this.points.at(-1)?.at ?? 0;
    this.points = from === this.base ? [] : this.points.slice(0, this.points.indexOf(from) + 1);
    this.memory.keepOnly([this.base, ...this.points].map((p) => p.memory));
    this.memory.putBack(from.memory);
    this.files.putBack(from.files);
    [this.stdout, this.stderr] = from.out;
    m.stackRestore(from.stack);
    this.files.written = 0;
    this.maxOutput = maxOutput;
    const last = key === this.key ? this.inputs : new Map<string, Uint8Array>();
    this.inputs = files;

    const goOn = () => (m._texlive_resume(), 0);
    let start = goOn;
    if (from === this.base) {
      this.key = key;
      this.ids.clear();
      const known = new Set(['/', '/project']);
      for (const [path, bytes] of files) {
        this.ids.set(path, this.create(`/project/${path}`, bytes, true, known));
      }
      m.FS.chdir(cwd);
      // A copy, because callMain puts the name of the program into the list it is given.
      start = () => m.callMain([...args]);
    } else {
      for (const [path, bytes] of files) this.files.replaceInput(this.ids.get(path)!, bytes);
      // Later runs are compared with the text of this one.
      for (const { files: f } of this.points) {
        for (const [id, seen] of f.seen) seen.bytes = files.get(this.pathOf(id)!)!;
      }
    }
    this.edits.clear();
    for (const [path, bytes] of files) {
      const before = last.get(path);
      const at = before ? firstDifference(before, bytes) : -1;
      if (at >= 0) this.edits.set(this.ids.get(path)!, at);
    }
    this.began = performance.now() - from.at;
    // The first point follows at once: it saves loading the format and the file index.
    this.nextAt = from === this.base ? 0 : performance.now() + (this.options.gapMs ?? 50);
    this.cancelled = false;
    let exitCode: number | null = null;
    while (exitCode === null) {
      this.pauseAt = performance.now() + PAUSE_MS;
      try {
        exitCode = start();
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        if (typeof status === 'number') {
          exitCode = status;
        } else if (err === PAUSE) {
          const paused = performance.now();
          await breathe();
          this.began += performance.now() - paused;
          m.stackRestore(this.pausedAt);
          if (this.cancelled) {
            this.points.push(this.copy(paused - this.began, this.pausedAt));
            throw new CancelledError('the run was cancelled');
          }
          start = goOn;
        } else {
          // The engine may have stopped anywhere. The next run starts from the beginning.
          this.key = '';
          throw err;
        }
      }
    }
    const outputs = new Map<string, Uint8Array>();
    this.collect('', outputs);
    return {
      exitCode,
      stdout: this.stdout,
      stderr: this.stderr,
      outputs,
      reused: from.at && Math.min(1, from.at / Math.max(total, performance.now() - this.began)),
    };
  }

  /** Whether everything that was read before this point reads the same now. */
  private holds(point: Point, files: ReadonlyMap<string, Uint8Array>): boolean {
    for (const [id, seen] of point.files.seen) {
      const now = files.get(this.pathOf(id) ?? '');
      if (!now || !stillHolds(seen, now)) return false;
    }
    return true;
  }

  private pathOf(file: number): string | undefined {
    for (const [path, id] of this.ids) if (id === file) return path;
    return undefined;
  }

  /** Called by the engine between two commands. */
  private offer(stack: number): number {
    const { maxBytes = 160 * 1024 * 1024, gapMs = 50 } = this.options;
    const before = performance.now();
    if (before >= this.pauseAt) {
      this.pausedAt = stack;
      throw PAUSE;
    }
    if (maxBytes === 0 || (before < this.nextAt && !this.closeToAnEdit())) return POLL;
    this.points.push(this.copy(before - this.began, stack));
    if (this.points.length > MAX_POINTS || this.memory.size > maxBytes) this.thinOut();
    const cost = performance.now() - before;
    // The time for copies is not work on the document.
    this.began += cost;
    this.nextAt = performance.now() + Math.max(gapMs, cost / SHARE);
    return POLL;
  }

  /** Once per edit, shortly before the engine reads what changed. */
  private closeToAnEdit(): boolean {
    for (const [file, at] of this.edits) {
      const upTo = this.files.seenUpTo(file);
      if (upTo === null || upTo < at - CLOSE) continue;
      this.edits.delete(file);
      if (upTo <= at) return true;
    }
    return false;
  }

  private copy(at: number, stack: number): Point {
    return {
      memory: this.memory.take(),
      files: this.files.take(),
      stack,
      at,
      out: [this.stdout, this.stderr],
    };
  }

  /** Drops a quarter of the points, those that have another one close by. */
  private thinOut(): void {
    const { points } = this;
    for (let n = Math.ceil(points.length / 4); n > 0 && points.length > 2; n--) {
      let least = 1;
      const room = (i: number) => points[i + 1]!.at - points[i - 1]!.at;
      for (let i = 2; i < points.length - 1; i++) if (room(i) < room(least)) least = i;
      points.splice(least, 1);
    }
    this.memory.keepOnly([this.base!, ...points].map((p) => p.memory));
  }

  private create(path: string, bytes: Uint8Array, project: boolean, known: Set<string>): number {
    this.mkdir(path.slice(0, path.lastIndexOf('/')), known);
    let failed = 0;
    const id = this.files.create(bytes, project, () => {
      failed = this.withPath(path, (p) => this.module._texlive_touch(p));
    });
    if (failed) throw new Error(`texlive-wasm: could not create ${path} (${failed})`);
    return id;
  }

  private mkdir(path: string, known: Set<string>): void {
    if (!path || known.has(path)) return;
    this.mkdir(path.slice(0, path.lastIndexOf('/')), known);
    this.module.FS.mkdir(path);
    known.add(path);
  }

  private withPath<T>(path: string, use: (at: number) => T): T {
    const size = 3 * path.length + 1;
    const at = this.module._malloc(size);
    try {
      this.module.stringToUTF8(path, at, size);
      return use(at);
    } finally {
      this.module._free(at);
    }
  }

  private collect(folder: string, out: Map<string, Uint8Array>): void {
    const { FS } = this.module;
    for (const name of FS.readdir(`/project/${folder}`)) {
      if (name === '.' || name === '..') continue;
      const path = folder ? `${folder}/${name}` : name;
      const { mode, ino } = FS.stat(`/project/${path}`);
      if ((mode & 0xf000) === 0x4000) this.collect(path, out);
      else {
        const bytes = this.files.output(ino);
        const input = this.inputs.get(path);
        // A file that came out as it went in is no news, and tells a caller that
        // runs until nothing changes to stop.
        if (bytes && !(input && firstDifference(input, bytes) < 0)) out.set(path, bytes.slice());
      }
    }
  }
}
