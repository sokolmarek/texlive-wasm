/**
 * Shared type definitions.
 */

export type EngineId =
  | 'pdflatex'
  | 'xelatex'
  | 'lualatex'
  | 'bibtexu'
  | 'xdvipdfmx'
  | 'makeindex'
  | 'biber';

export interface EngineConfig {
  /** URL or absolute path of the engine `.wasm` artifact. */
  enginePath?: string;
  /** URL or absolute path of the engine's pre-built `.fmt` file (LaTeX format). */
  fmtPath?: string;
  /** URL or absolute path of the `tex-packages.json` manifest. */
  manifestUrl?: string;
  /**
   * URL of a core TDS tarball (`.tar.gz` / `.tar.br` / plain `.tar`). The
   * engine worker fetches and unpacks it itself at init (a BundleFS is
   * created worker-side), so repeated engine instances share the browser
   * HTTP cache instead of shipping file bytes over the RPC boundary.
   */
  bundleUrl?: string;
  /**
   * SHA-256 (hex) of the bundle at `bundleUrl`. Required for a cross-origin
   * bundle: those bytes are the entire TeX tree the engine executes. A bundle
   * named by a manifest carries its digest there (`coreBundleSha256`) and
   * needs nothing here.
   */
  bundleSha256?: string;
  /**
   * Load assets that nothing pins: a cross-origin bundle with no SHA-256, and
   * cached/CDN files when no manifest is available to check them against.
   * Default: false. Development escape hatch — in production a bundle is
   * either same-origin, digest-pinned, or not loaded.
   */
  allowUnverifiedAssets?: boolean;
  /**
   * URL of `icudt78l.dat` (ICU locale data). Only used by ICU engines
   * (xelatex, bibtexu). XeTeX only breaks lines of some languages differently
   * without it, but bibtexu cannot sort and always ends with exit code 3.
   */
  icuDataUrl?: string;
  /** When supplied, FETCHFS uses this as the CDN base for long-tail packages. */
  cdnBaseUrl?: string;
  /**
   * Carry engine-written caches under /tmp/texmf-var (luaotfload's font-name
   * database, etc.) across runs of the same engine handle. Default: true.
   * The cache lives in the worker, so it never outlives the TDS it was
   * built from. Set false to give every run a pristine cache dir.
   */
  persistTexmfVar?: boolean;
  /**
   * Mount the TeX tree lazily (default: true on engines built with the
   * wasmfs-lazy backend): file bytes stay on the JS side and are copied
   * into the wasm heap only when the engine reads them — instead of
   * materializing the entire tree into MEMFS per run. Set false to force
   * eager materialization. Ignored (always eager) for biber and for
   * artifacts without the backend.
   */
  lazyTds?: boolean;
  /**
   * How much memory pdfLaTeX may use to remember states of a compile. The next
   * run goes on from the last state that an edit did not touch, and gives the same
   * result as a run from the start, except for the time: TeX looks at the clock once,
   * when it starts, so a run that goes on keeps the time of the first one. That shows
   * in `\time` and in the creation date of the PDF. On another day a run always starts
   * from the beginning. `false` turns it off, also after a run that was cancelled; the
   * default is 160 MB.
   */
  restorePoints?: false | { maxBytes?: number };
  /** Whether to use a Web Worker (default: true in browser, false in Node). */
  useWorker?: boolean;
  /**
   * Stops loading the engine; `createEngine()` then rejects. Once it is there, only
   * the `signal` of a run matters.
   */
  signal?: AbortSignal;
  /** Verbosity for engine stdout/stderr piped through the wrapper. */
  verbose?: 'silent' | 'info' | 'debug';
  /**
   * Optional explicit VFS layer chain. If omitted, defaults to
   * [BundleFS(core), TauriFS or OPFS if available, FETCHFS if cdnBaseUrl set].
   */
  vfs?: VfsBackend[];
}

export interface FileInput {
  /** Path inside `/project` (relative). */
  path: string;
  content: string | Uint8Array;
}

/**
 * One run of an engine. pdfLaTeX can go on from the middle of an earlier run, and the
 * time in the document is then still that of the first one, see
 * `EngineConfig.restorePoints`.
 */
export interface RunOptions {
  /** argv after the program name. e.g. ['--no-shell-escape', 'main.tex']. */
  args: string[];
  /** Files dropped into /project before the engine starts. */
  files?: FileInput[];
  /** Working directory inside the engine. Default: `/project`. */
  cwd?: string;
  /** stdin payload. Reserved — not implemented yet. */
  stdin?: string | Uint8Array;
  /**
   * kpathsea variable overrides (TEXINPUTS, TEXMFCNF, ...). Injected as
   * `-cnf-line=KEY=VAL` args for the TeX engines; ignored for bibtexu,
   * xdvipdfmx and makeindex (Emscripten freezes real env vars at init).
   */
  env?: Record<string, string>;
  /**
   * Maximum wall-clock time before the run is stopped, in ms. See `signal` for
   * what that does to the handle.
   */
  timeoutMs?: number;
  /**
   * Stops the run, which then rejects. pdfLaTeX listens between two commands, and
   * its handle can be used again: with restore points the next run even goes on where
   * this one stopped.
   * The other engines, and a macro that never ends, can only be stopped with their
   * worker. Ask `isReady()` which of the two it was.
   * Consumed on the main thread — an AbortSignal is not structured-cloneable
   * and never crosses the worker boundary.
   */
  signal?: AbortSignal;
  /**
   * Stops pdfLaTeX when it has written this many bytes in one run, before a macro
   * that prints without end fills the memory. Default: no limit.
   */
  maxOutputBytes?: number;
  /**
   * If true (default), the worker parses missing-file errors out of the .log
   * after a failed compile, asks the VFS backends for those paths, writes
   * them into MEMFS, and retries the compile once. Set false to disable, or
   * `{ maxRetries }` to allow more rounds — useful when lazily-fetched
   * packages `\RequirePackage` further missing files and the backends are
   * cheap to consult (local TauriFS reads, warm OPFS cache).
   */
  lazyFetch?: boolean | { maxRetries?: number };
  /**
   * Called while pdfLaTeX still works, with the pages that are done: after an edit
   * once, as soon as the page with the edit is there, otherwise now and then. Only
   * when the whole document takes a second longer, and only from an engine with
   * restore points.
   */
  onPreview?: (preview: Preview) => void;
  /** The page somebody looks at. A preview waits until it is there. */
  previewPage?: number;
  /** Called up to ten times a second while the engine works. The result has it all. */
  onProgress?: (progress: Progress) => void;
}

export interface Progress {
  /** What the engine printed since the last call. */
  output: string;
  /** The pages that are done. Only from an engine with restore points. */
  pages?: number;
}

/**
 * A complete PDF file, but only the first pages of the document. What LaTeX writes
 * at the very end is missing: TikZ keeps its transparency there, for example.
 */
export interface Preview {
  pdf: Uint8Array;
  pages: number;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /**
   * Files the engine PRODUCED under /project, keyed by path. Inputs the
   * caller supplied are not echoed back: on a multi-pass compile the project's
   * images and fonts would otherwise cross the worker boundary once per pass. The
   * same goes for an .aux file and the like that came out as it went in, so a
   * caller sees when nothing changes any more. The PDF, the log and the SyncTeX
   * file are always here if the run made them, also when `files` had the same.
   */
  outputs: Map<string, Uint8Array>;
  /** Convenience: concatenated TeX `.log` if present. */
  log: string;
  /** Wall-clock duration of the engine invocation. */
  durationMs: number;
  /** How many lazy-fetch retries the worker had to perform. */
  lazyFetchRetries?: number;
  /**
   * Whether the TeX tree was mounted lazily (bytes stay JS-side) or copied
   * into the wasm heap eagerly. False means every instance paid for a full
   * TDS copy — the eager fallback is correct but costs hundreds of MB.
   */
  lazyTds?: boolean;
  /** The share of the work, 0 to 1, that was taken over from the last run. */
  reused?: number;
}

export interface LogEntry {
  cmd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  log: string;
}

export interface CompileResult {
  success: boolean;
  pdf?: Uint8Array;
  synctex?: Uint8Array;
  log: string;
  logs: LogEntry[];
  exitCode: number;
}

/**
 * A pluggable VFS backend mounted under `/texmf-dist`.
 *
 * Layers are consulted in order; the first one that resolves wins.
 * Implementations may be sync or async. Backends that expose list() are
 * drained into MEMFS when the engine initializes; the others are consulted
 * on demand by the lazy-fetch retry after a failed pass (see worker.ts).
 */
export interface VfsBackend {
  readonly id: string;
  /**
   * Returns the file contents if the backend has it, otherwise null.
   * Implementations should NOT throw on missing files.
   */
  read(tdsPath: string): Promise<Uint8Array | null> | Uint8Array | null;
  /** Cheap existence check; default is to attempt a read. */
  exists?(tdsPath: string): Promise<boolean> | boolean;
  /** Optional: enumerate all known paths under a TDS subtree. */
  list?(tdsPrefix: string): Promise<string[]> | string[];
  /** Optional: invoked once when the engine initializes. */
  init?(): Promise<void> | void;
  /** Optional: invoked when the engine is disposed. */
  dispose?(): Promise<void> | void;
}

export interface EngineHandle {
  readonly id: EngineId;
  readonly config: Readonly<EngineConfig>;
  /** Direct argv invocation. */
  run(options: RunOptions): Promise<RunResult>;
  /**
   * Adds files to the TeX tree of a running engine, by their path in it, such as
   * `tex/latex/siunitx/siunitx.sty`. A font also needs its line in a font map.
   */
  addFiles(files: FileInput[]): Promise<void>;
  /** Release the worker and any allocated WASM heap. */
  dispose(): Promise<void>;
  /** Whether the underlying worker/module has been instantiated. */
  isReady(): boolean;
}
