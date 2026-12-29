/**
 * One engine that runs again and again, and only does what an edit made necessary.
 *
 * A TeX program cannot run twice in one instance, because its variables keep what
 * the first run left. Here the memory is put back instead: to the state before the
 * first command, or to a restore point in the middle of the document when
 * everything that was read until there is still the same. The run then goes on
 * from that point, and its results are those of a run from the start. Only the clock
 * is not asked again: TeX looks at it once, when it starts.
 */

import {
  FileStore,
  firstDifference,
  stillHolds,
  type Change,
  type FilesPoint,
  type Seen,
} from './file-store';
import { MemoryHistory, type MemoryAccess, type MemoryPoint } from './memory-history';
import type { Preview } from './types';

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
  /** Closes the PDF file early. Absent in the first engines with restore points. */
  _texlive_finish?(): void;
  _texlive_pages?(): number;
  texliveLazyBackend?: unknown;
  texliveCheckpoint?: (stack: number) => number;
  texliveSizeMatters?: (how: number) => void;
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
  /** Memory that the restore points may take. 0 turns them off, and no run leaves any. */
  maxBytes?: number;
  /** Aim at one restore point per this many milliseconds. */
  gapMs?: number;
  /** A preview has to come this many milliseconds before the whole document. */
  previewMs?: number;
}

export interface SessionRun {
  args: string[];
  /** Everything in the folder of the project, by relative path. */
  files: ReadonlyMap<string, Uint8Array>;
  cwd?: string;
  /** Stops an engine that has written this many bytes. */
  maxOutput?: number;
  preview?: PreviewOptions;
  /** Called ten times a second, with the number of finished pages. */
  onPause?: (pages?: number) => void;
}

export interface PreviewOptions {
  show: (preview: Preview) => void;
  /** The page somebody looks at. A preview without it would be of no use. */
  page?: number;
}

export interface SessionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** What the run wrote, by relative path. A file that TeX reads again, such as an .aux
   *  file, is left out when it came out as it went in. */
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
/** The same, to look at the pages that are done. */
const LOOK = Symbol('look');
/** Commands of TeX between two looks at the clock, a fraction of a millisecond. */
const POLL = 200;
/** What somebody runs TeX for. It is returned in any case, see collect(). */
const RESULT = /\.(?:pdf|dvi|xdv|log|synctex(?:\.gz)?)$/;
/** How close before an edit a point is wanted, in bytes: about a paragraph. */
const CLOSE = 3000;
/** So many places are remembered. Somebody who writes goes back and forth. */
const MAX_PLACES = 4;

/** Where somebody changed a file. The next change is likely there too. */
interface Place {
  at: number;
  /** Since the last run, and not before that. */
  now: boolean;
  /** Whether there is a point shortly before it. */
  close: boolean;
  passed: boolean;
}

export class OutputLimitError extends Error {
  override name = 'EngineOutputLimitError';
}

export class CancelledError extends Error {
  override name = 'EngineCancelledError';
}

const holds = (seen: Readonly<Seen> | undefined, change: Change): boolean =>
  !seen || stillHolds(seen, change);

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
  /** What has to be equal for any point to hold: arguments, names of files, the day. */
  private key = '';
  private readonly ids = new Map<string, number>();
  private inputs: ReadonlyMap<string, Uint8Array> = new Map();
  /** By path, the latest at the end. */
  private readonly places = new Map<string, Place>();
  /** What the last run wrote. A change to that is nobody's edit. */
  private wrote: ReadonlySet<string> = new Set();
  private edited = false;
  private began = 0;
  private nextAt = 0;
  private maxOutput = Infinity;
  private pauseAt = 0;
  private pausedAt = 0;
  private cancelled = false;
  private preview: PreviewOptions | null = null;
  /** The document has to have more pages than this for the next preview. */
  private previewAfter = Infinity;
  /** And has to be this far, in milliseconds of work. */
  private previewFrom = 0;
  /** Milliseconds of work in the last run that came to its end. */
  private length = 0;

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
    module.texliveSizeMatters = (how) => void (files.sizeAsked = how);
  }

  /** Whether there is something to go on from in the next run. */
  private get remembers(): boolean {
    return this.options.maxBytes !== 0;
  }

  private get previewMs(): number {
    return this.options.previewMs ?? 1000;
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
    preview,
    onPause,
  }: SessionRun): Promise<SessionResult> {
    if (!this.base) throw new Error('texlive-wasm: mount() comes before run()');
    const { module: m } = this;
    const key = JSON.stringify([args, cwd, new Date().toDateString(), [...files.keys()].sort()]);
    let from = this.base;
    for (const place of this.places.values()) place.now = false;
    if (key === this.key) {
      const changes = new Map<number, Change>();
      for (const [path, bytes] of files) {
        const before = this.inputs.get(path)!;
        const at = firstDifference(before, bytes);
        if (at < 0) continue;
        const id = this.ids.get(path)!;
        changes.set(id, { at, sameLength: before.length === bytes.length });
        if (this.wrote.has(path)) continue;
        this.places.delete(path);
        this.places.set(path, { at, now: true, close: false, passed: false });
      }
      for (const point of this.points) {
        if (![...changes].every(([id, c]) => holds(point.files.seen.get(id), c))) break;
        from = point;
      }
    }
    this.points = from === this.base ? [] : this.points.slice(0, this.points.indexOf(from) + 1);
    this.memory.keepOnly([this.base, ...this.points].map((p) => p.memory));
    this.memory.putBack(from.memory);
    this.files.putBack(from.files);
    [this.stdout, this.stderr] = from.out;
    m.stackRestore(from.stack);
    this.files.written = 0;
    this.maxOutput = maxOutput;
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
      this.files.rivals.clear();
      for (const [path, id] of this.ids) {
        const rival = this.ids.get(`${path}.tex`);
        if (rival !== undefined) this.files.rivals.add(id).add(rival);
      }
      m.FS.chdir(cwd);
      // A copy, because callMain puts the name of the program into the list it is given.
      start = () => m.callMain([...args]);
    } else {
      for (const [path, bytes] of files) this.files.replaceInput(this.ids.get(path)!, bytes);
    }
    this.edited = this.findPlaces();
    this.began = performance.now() - from.at;
    // The first point follows at once: it saves loading the format and the file index.
    this.nextAt = from === this.base ? 0 : performance.now() + (this.options.gapMs ?? 50);
    this.cancelled = false;
    this.preview = (m._texlive_finish && m._texlive_pages && preview) || null;
    // After an edit the page with it is wanted. Without one nothing was shown yet,
    // so whatever there is after a moment is welcome, and more of it later.
    this.previewAfter = this.edited ? Infinity : Math.max(1, preview?.page ?? 1);
    this.previewFrom = this.edited ? 0 : this.previewMs;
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
          onPause?.(m._texlive_pages?.());
          await breathe();
          this.began += performance.now() - paused;
          m.stackRestore(this.pausedAt);
          if (this.cancelled) {
            if (this.remembers) this.points.push(this.copy(paused - this.began, this.pausedAt));
            throw new CancelledError('the run was cancelled');
          }
          start = goOn;
        } else if (err === LOOK) {
          m.stackRestore(this.pausedAt);
          this.look();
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
    this.wrote = new Set(outputs.keys());
    this.length = performance.now() - this.began;
    return {
      exitCode,
      stdout: this.stdout,
      stderr: this.stderr,
      outputs,
      reused: from.at / this.length,
    };
  }

  /** Called by the engine between two commands. */
  private offer(stack: number): number {
    const { maxBytes = 160 * 1024 * 1024, gapMs = 50 } = this.options;
    const before = performance.now();
    if (before >= this.pauseAt) {
      this.pausedAt = stack;
      throw PAUSE;
    }
    const close = this.closeToAPlace();
    if (this.preview && this.canLook(before - this.began)) {
      this.pausedAt = stack;
      throw LOOK;
    }
    if (!this.remembers || (before < this.nextAt && !close)) return POLL;
    this.points.push(this.copy(before - this.began, stack));
    if (this.points.length > MAX_POINTS || this.memory.size > maxBytes) this.thinOut();
    const cost = performance.now() - before;
    // The time for copies is not work on the document.
    this.began += cost;
    this.nextAt = performance.now() + Math.max(gapMs, cost / SHARE);
    return POLL;
  }

  /** Prepares for a point before each place. Returns whether one is new. */
  private findPlaces(): boolean {
    for (const path of this.places.keys()) {
      if (this.places.size > MAX_PLACES) this.places.delete(path);
    }
    this.files.forgetStops();
    let found = false;
    for (const [path, place] of this.places) {
      const id = this.ids.get(path);
      if (id === undefined) continue;
      found ||= place.now;
      const upTo = this.files.seenUpTo(id);
      place.passed = upTo !== null && upTo > place.at;
      place.close = upTo !== null && upTo >= place.at - CLOSE;
      // Not right before it, because the next change can begin a few letters earlier.
      this.files.stopAt(id, place.at - Math.min(200, place.at >> 1));
    }
    return found;
  }

  /** Once per place, shortly before the engine reads what is there. */
  private closeToAPlace(): boolean {
    for (const [path, place] of this.places) {
      if (place.passed) continue;
      const id = this.ids.get(path);
      const upTo = id === undefined ? null : this.files.seenUpTo(id);
      if (upTo === null || upTo < place.at - CLOSE) continue;
      if (upTo <= place.at) {
        if (place.close) continue;
        place.close = true;
        return true;
      }
      place.passed = true;
      if (place.now && this.preview && this.previewAfter === Infinity) {
        // It is on the page that is being filled now, or runs over to the next.
        const pages = this.module._texlive_pages!();
        this.previewAfter = Math.max(pages + 1, this.preview.page ?? 1);
      }
    }
    return false;
  }

  private canLook(at: number): boolean {
    if (at < this.previewFrom || this.module._texlive_pages!() <= this.previewAfter) return false;
    if (this.length === 0 || this.length - at > this.previewMs) return true;
    this.preview = null;
    return false;
  }

  /** Has the PDF file finished as it is, hands it over and takes it all back. */
  private look(): void {
    const { module: m } = this;
    const { show } = this.preview!;
    const before = performance.now();
    const at = before - this.began;
    const pages = m._texlive_pages!();
    const point = this.copy(at, this.pausedAt);
    if (this.remembers) this.points.push(point);
    try {
      m._texlive_finish!();
      const made = new Map<string, Uint8Array>();
      this.collect('', made);
      for (const [path, pdf] of made) if (path.endsWith('.pdf')) show({ pdf, pages });
    } catch {
      // Whatever is wrong with the document, the run itself will say so.
    }
    this.memory.putBack(point.memory);
    this.files.putBack(point.files);
    [this.stdout, this.stderr] = point.out;
    m.stackRestore(point.stack);
    if (!this.remembers) this.memory.keepOnly([this.base!.memory]);
    this.began += performance.now() - before;
    // After an edit one is enough: what follows is on other pages.
    if (this.edited) this.preview = null;
    this.previewAfter = pages;
    this.previewFrom = 2 * at;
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
    // The first saves loading the format, and the last is where the run is.
    const needed = new Set([points[0], points.at(-1)]);
    for (const [path, { at }] of this.places) {
      const id = this.ids.get(path);
      if (id === undefined) continue;
      let before = points[0];
      for (const p of points) if ((p.files.seen.get(id)?.upTo ?? 0) <= at) before = p;
      needed.add(before);
    }
    for (let n = Math.ceil(points.length / 4); n > 0; n--) {
      const room = (i: number) => points[i + 1]!.at - points[i - 1]!.at;
      let least = -1;
      for (let i = 1; i < points.length - 1; i++) {
        if (!needed.has(points[i]) && (least < 0 || room(i) < room(least))) least = i;
      }
      if (least < 0) break;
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
        if (!bytes) continue;
        const input = this.inputs.get(path);
        // An .aux file that came out as it went in is no news, and tells a caller that
        // runs until nothing changes to stop. But a caller that hands in the PDF of the
        // last run still has to learn that this run made one.
        const news = RESULT.test(path) || !input || firstDifference(input, bytes) >= 0;
        if (news) out.set(path, bytes.slice());
      }
    }
  }
}
