/**
 * latexmk-style driver — multi-pass orchestration.
 *
 * Re-implements the small subset of latexmk's logic we actually need:
 *   1. Run the TeX engine.
 *   2. If `bibtex: 'auto'` and the document contains classic
 *      `\bibliography{…}` — or uses biblatex with `backend=bibtex` — run
 *      bibtexu against the .aux. biblatex documents on the default biber
 *      backend get biber.
 *   3. If `makeindex: 'auto'` and an .idx was produced (or changed), run
 *      makeindex.
 *   4. Re-run the TeX engine until its `.aux` files stabilize (max 4 passes)
 *      and no "Rerun to get cross-references right" message appears in the log.
 *      With the state of the last compile (`previous`) that is often one pass.
 *   5. For xelatex, run xdvipdfmx on the resulting .xdv.
 *   6. Collect outputs (.pdf, .synctex.gz, .log).
 *
 * Each engine runs in its own worker with an isolated filesystem that is
 * wiped on every run, so the accumulated project state (sources + generated
 * .aux/.bbl/.idx/.ind/.xdv) is re-materialized into every invocation.
 *
 * Single source of truth for the compile pipeline. Engine wrappers (PdfLatex,
 * XeLatex, LuaLatex) handle individual invocations.
 */

import type {
  CompileResult,
  EngineConfig,
  EngineHandle,
  EngineId,
  FileInput,
  LogEntry,
  Progress,
  RunResult,
} from '../core/types';
import { firstDifference } from '../core/file-store';
import { safeRelativePath } from '../core/paths';
import type { RunLimits } from '../engines/base';
import { PdfLatex } from '../engines/pdflatex';
import { XeLatex } from '../engines/xelatex';
import { LuaLatex } from '../engines/lualatex';
import { Bibtexu } from '../engines/bibtexu';
import { Biber } from '../engines/biber';
import { Makeindex } from '../engines/makeindex';
import { Xdvipdfmx } from '../engines/xdvipdfmx';

export type LatexmkEngine = 'pdflatex' | 'xelatex' | 'lualatex';

export interface LatexmkOptions {
  engine: LatexmkEngine;
  mainTex: string;
  files: FileInput[];
  /**
   * How to build the engines this driver needs. Every engine is a separate
   * wasm artifact, so at minimum each needs its `enginePath`; pass one config
   * for all of them, or a factory to vary it per engine:
   *
   *     engineConfig: (id) => ({ enginePath: `/texlive-wasm/${id}.wasm`, bundleUrl })
   *
   * Engines supplied via `handles` are used as-is and ignore this.
   */
  engineConfig?: EngineConfig | ((id: EngineId) => EngineConfig);
  /** 'auto' (default) inspects the source; true forces; false skips. */
  bibtex?: boolean | 'auto';
  /**
   * biber for default-backend biblatex documents. 'auto' (default) runs it
   * when the sources load biblatex without `backend=bibtex`. Requires a
   * biber engine handle (or enginePath config) — the artifact is optional
   * and larger than the others (~10 MB + its VFS bundle).
   */
  biber?: boolean | 'auto';
  makeindex?: boolean | 'auto';
  /**
   * Re-run for cross-refs/TOC. 'auto' (default) stops when .aux stabilizes;
   * false forces a single pass; { maxPasses } caps the loop.
   */
  rerun?: boolean | 'auto' | { maxPasses: number };
  /**
   * The `state` of the last compile of this project. The numbers, the bibliography
   * and the index are then taken from there, and only made again when they changed:
   * an edit of the text usually takes one pass instead of two or three.
   *
   * A compile with errors returns no state. The one before it can be used until there
   * is a new one. When it does not fit the document any more, because another package or
   * macro is used, an error starts the compile once more without it.
   */
  previous?: LatexmkState;
  /**
   * Stop at the first TeX error. Default: true. With false the document is
   * finished as well as possible; `success` is false all the same.
   */
  haltOnError?: boolean;
  /** What the engine that runs now prints, and how many pages are done. */
  onProgress?: (progress: Progress & { pass: number; engine: EngineId }) => void;
  /** Pass -synctex=1 so the engine emits a .synctex.gz. Default: false. */
  synctex?: boolean;
  /**
   * Deadline for the WHOLE pipeline, in ms — every pass and every helper
   * shares it, so a document that loops forever cannot outlive it by running
   * one more pass. Default: none (each individual invocation still carries
   * the wrapper default, see engines/base DEFAULT_RUN_TIMEOUT_MS).
   * It stops the engine that runs just then. See `RunOptions.signal` for what
   * that does to its handle, and ask `isReady()` before throwing one of
   * `handles` away: pdfLaTeX usually stays usable.
   */
  timeoutMs?: number;
  /** Cancels the pipeline, with the same effect on the handles as `timeoutMs`. */
  signal?: AbortSignal;
  /** Verbosity forwarded to engines this driver creates. */
  verbose?: 'silent' | 'info' | 'debug';
  /**
   * Engines to reuse instead of letting this driver build them from
   * `engineConfig` — e.g. handles kept alive by an EngineManager.
   */
  handles?: {
    tex?: EngineHandle;
    bibtex?: EngineHandle;
    biber?: EngineHandle;
    makeindex?: EngineHandle;
    xdvipdfmx?: EngineHandle;
  };
}

export interface LatexmkResult extends CompileResult {
  /** Number of TeX engine passes actually run. */
  passes: number;
  /** For `previous` of the next compile. Absent after an error. */
  state?: LatexmkState;
}

/** What one compile leaves for the next. Can be stored, for example in IndexedDB. */
export interface LatexmkState {
  mainTex: string;
  engine: LatexmkEngine;
  /** Generated files that TeX reads again. */
  files: Map<string, Uint8Array>;
  /**
   * What the caller's files held where a generated one took their place, such as an old
   * .bbl file in the folder of the project. If they hold something else the next time,
   * somebody changed them since, and the state is not used.
   */
  replaced: Map<string, Uint8Array>;
  /** What the bibliography was made from. */
  bibliography: string | null;
  /** The packages and macros of the document, on which it depends whether `files` fit it. */
  definitions: string;
}

const RERUN_PATTERNS = [
  /Rerun to get cross-references right/,
  /Rerun to get citations correct/,
  /Label\(s\) may have changed/,
  /No file [^.]+\.toc/,
  /Package rerunfilecheck Warning/,
  // biblatex's generic rerun request (it settles labels/backrefs late).
  /Please rerun LaTeX/,
  /Please \(re\)run Biber/,
];

const DEFAULT_MAX_PASSES = 4;
// biblatex needs an extra settling pass: tex → bibtex → tex → tex is the
// common case, and backref/label passes can add one more.
const BIBLATEX_MAX_PASSES = 5;

export async function latexmk(opts: LatexmkOptions): Promise<LatexmkResult> {
  const stripExt = (p: string) => p.replace(/\.tex$/i, '');
  // TeX writes all outputs into the cwd under the jobname (= input basename),
  // even when mainTex lives in a subdirectory — key everything by basename.
  const base = stripExt(opts.mainTex).split('/').pop()!;
  const auxPath = `${base}.aux`;
  const bblPath = `${base}.bbl`;
  const bcfPath = `${base}.bcf`;
  const idxPath = `${base}.idx`;
  const indPath = `${base}.ind`;
  const xdvPath = `${base}.xdv`;
  const pdfPath = `${base}.pdf`;
  const logPath = `${base}.log`;
  const synctexPath = `${base}.synctex.gz`;
  // For the caller. No later pass reads them, so none gets them.
  const results = new Set(
    ['pdf', 'dvi', 'xdv', 'log', 'blg', 'ilg', 'synctex', 'synctex.gz'].map((e) => `${base}.${e}`),
  );

  const logs: LogEntry[] = [];
  const isXetex = opts.engine === 'xelatex';

  const biblatexMode = usesBiblatex(opts.files);

  const rerunMode = opts.rerun ?? 'auto';
  const maxPasses =
    rerunMode === false
      ? 1
      : typeof rerunMode === 'object'
        ? Math.max(1, rerunMode.maxPasses)
        : biblatexMode
          ? BIBLATEX_MAX_PASSES
          : DEFAULT_MAX_PASSES;

  // Detect bibtex/biber/makeindex from sources if 'auto'.
  const needBibtex = resolveAuto(opts.bibtex, () => detectBibtex(opts.files, biblatexMode));
  // biber serves default-backend biblatex docs; mutually exclusive with the
  // bibtex path (backend=bibtex routes through bibtexu instead).
  const needBiber =
    !needBibtex &&
    resolveAuto(opts.biber, () => biblatexMode && !biblatexBackendIsBibtex(opts.files));
  const needMakeindex = resolveAuto(opts.makeindex, () => detectMakeindex(opts.files));

  const texExtraArgs = opts.synctex ? ['-synctex=1'] : [];

  const given = new Map<string, Uint8Array>(
    opts.files.map((f) => [safeRelativePath(f.path) ?? f.path, contentToBytes(f.content)]),
  );

  // What a run reads as an earlier one left it. A source that the document writes itself
  // is none of that: LaTeX would take the old one for a file of the user and leave it.
  const embedded = embeddedFiles(opts.files, base);
  // What a tool made counts for as long as that tool is wanted.
  const ofTools = new Map([
    [bblPath, needBibtex || needBiber],
    [indPath, needMakeindex],
  ]);
  const isKept = (path: string): boolean =>
    ofTools.get(path) ?? !(results.has(path) || SOURCE.test(path) || embedded.has(path));

  const last =
    opts.previous?.mainTex === opts.mainTex && opts.previous.engine === opts.engine
      ? opts.previous
      : null;
  const previous = last && isNewest(last, given) ? last : null;
  let outputs = new Map([...(previous?.files ?? [])].filter(([path]) => isKept(path)));
  let lastBib = (outputs.has(bblPath) && previous?.bibliography) || null;
  let lastIdx = outputs.has(indPath) ? exactly(outputs.get(idxPath)!) : null;
  let lastAux: string | null = null;
  let pass = 0;
  let left = maxPasses;
  let restarted = false;
  let exitCode = 0;
  /** Of a tool. A later pass of TeX does not make it good. */
  let toolError = 0;
  const halt = opts.haltOnError !== false;
  const toolFails = (code: number): boolean => {
    toolError ||= code;
    return halt && code !== 0;
  };

  const definitions = definitionsOf(given, base);
  let sources = given;
  // The folder of the project as it is now: the caller's files overlaid with all
  // generated ones so far (fresh .aux/.bbl/.ind win over any same-named input).
  // An engine does not return an .aux file that came out as the caller gave it, so
  // whoever wants to know what is in one has to look here.
  const folder = () => new Map([...sources, ...outputs].filter(([path]) => !results.has(path)));
  const materialize = (): FileInput[] =>
    [...folder()].map(([path, content]) => ({ path, content }));

  const tex = buildTexEngine(opts);
  // Helper wrappers are created lazily, at most once, and disposed at the
  // end (dispose() is a no-op for wrappers borrowing a caller handle).
  let bibtexWrapper: Bibtexu | null = null;
  let biberWrapper: Biber | null = null;
  let makeindexWrapper: Makeindex | null = null;
  let xdvipdfmxWrapper: Xdvipdfmx | null = null;

  const pushLog = (cmd: string, r: RunResult) => {
    logs.push({ cmd, exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, log: r.log });
  };

  // The deadline covers the pipeline, not one invocation: each engine call
  // gets whatever is left of it, so extra passes cannot extend it.
  const deadline = opts.timeoutMs !== undefined ? performance.now() + opts.timeoutMs : null;
  const budget = (engine: EngineId): RunLimits => {
    const limits: RunLimits = {};
    const { onProgress } = opts;
    if (onProgress) limits.onProgress = (p) => onProgress({ ...p, pass, engine });
    if (opts.signal) limits.signal = opts.signal;
    if (deadline !== null) {
      const left = Math.ceil(deadline - performance.now());
      if (left <= 0) {
        throw new Error(`latexmk: pipeline exceeded timeoutMs=${opts.timeoutMs}`);
      }
      limits.timeoutMs = left;
    }
    return limits;
  };

  try {
    while (left-- > 0) {
      pass++;
      const before = folder();
      const result = await tex.compile({
        mainTex: opts.mainTex,
        files: materialize(),
        extraArgs: texExtraArgs,
        haltOnError: halt,
        ...budget(opts.engine),
        // XeTeX in WASM cannot spawn xdvipdfmx itself (no popen); we always
        // hold the .xdv and finalize with our own xdvipdfmx pass below.
        ...(isXetex ? { noPdf: true } : {}),
      });
      pushLog(`${opts.engine} ${opts.mainTex}`, result);
      outputs = mergeOutputs(outputs, result.outputs);
      // The last pass counts: what the first one misses can be there by then.
      exitCode = result.exitCode;
      if (exitCode !== 0 && (halt || !result.outputs.has(isXetex ? xdvPath : pdfPath))) {
        // An old table of contents can use a command that the document no longer has, and
        // natbib stops in the second pass at what plain BibTeX left. The caller would keep
        // its state after an error, and never get out of it. While the definitions are
        // those that the state was made with, it is not to blame. Then a new start would
        // only cost time and the restore points, at every half-written command.
        if (restarted || !last || last.definitions === definitions) break;
        restarted = true;
        // The same file can lie in the caller's folder. The state does not have it if it
        // came out as the caller gave it, or if the document does without that list just now.
        const made = new Set([
          ...ofTools.keys(),
          ...writtenByTex(given, base),
          ...writtenByTex(last.files, base),
          // Under a name that nobody else gives to one.
          ...[...last.files.keys()].filter((p) => p.endsWith('.aux') || p.startsWith(`${base}.`)),
        ]);
        sources = new Map([...given].filter(([path]) => !(made.has(path) && isKept(path))));
        outputs.clear();
        lastBib = null;
        lastIdx = null;
        left = maxPasses;
        continue;
      }

      let helpersRan = false;
      const now = folder();

      // Bibtex whenever the citations, the style or a .bib file changed. The document
      // can write a .bib file too, so they are looked at after each pass.
      const cites =
        needBibtex && now.has(auxPath) ? citationsOf(now) + bibliographyFiles(now) : null;
      if (cites !== null && cites !== lastBib) {
        lastBib = cites;
        bibtexWrapper ??= new Bibtexu(wrapperConfig(opts, 'bibtexu', opts.handles?.bibtex));
        const r = await bibtexWrapper.run({
          auxFile: auxPath,
          files: materialize(),
          ...budget('bibtexu'),
          // Without --wolfgang, which biblatex once needed: it lowers the limits
          // that texmf.cnf sets today.
        });
        pushLog(`bibtexu ${auxPath}`, r);
        outputs = mergeOutputs(outputs, r.outputs);
        // bibtex exit statuses: 0 spotless, 1 warnings, 2 errors, 3 fatal.
        // Warnings are routine (empty fields etc.) and must not abort.
        if (r.exitCode >= 2 && toolFails(r.exitCode)) break;
        helpersRan = true;
      }

      // Biber whenever the .bcf appeared or changed — biblatex rewrites the
      // control file when options/citations change; a stable .bcf means
      // biber's work is already reflected in the .bbl.
      if (needBiber && now.has(bcfPath)) {
        const bcfNow = exactly(now.get(bcfPath)!) + bibliographyFiles(now);
        if (bcfNow !== lastBib) {
          lastBib = bcfNow;
          biberWrapper ??= new Biber(wrapperConfig(opts, 'biber', opts.handles?.biber));
          const r = await biberWrapper.run({
            jobname: base,
            files: materialize(),
            ...budget('biber'),
          });
          pushLog(`biber ${base}`, r);
          outputs = mergeOutputs(outputs, r.outputs);
          // biber exits 0 on success (warnings included); >=2 is a hard error.
          if (r.exitCode >= 2 && toolFails(r.exitCode)) break;
          helpersRan = true;
        }
      }

      // Makeindex whenever the .idx appeared or changed.
      if (needMakeindex && now.has(idxPath)) {
        const idxNow = exactly(now.get(idxPath)!);
        if (idxNow !== lastIdx) {
          lastIdx = idxNow;
          makeindexWrapper ??= new Makeindex(
            wrapperConfig(opts, 'makeindex', opts.handles?.makeindex),
          );
          const r = await makeindexWrapper.run({
            idxFile: idxPath,
            files: materialize(),
            ...budget('makeindex'),
          });
          pushLog(`makeindex ${idxPath}`, r);
          outputs = mergeOutputs(outputs, r.outputs);
          // A failed makeindex used to be swallowed: the document still built,
          // but with a stale or missing index and success:true — a wrong
          // document reported as a right one. makeindex exits non-zero only on
          // real errors (a bad style file, unreadable .idx), so treat it like
          // every other helper failure.
          if (toolFails(r.exitCode)) break;
          helpersRan = true;
        }
      }

      if (left <= 0) break;
      const aux = auxOf(folder());
      const log = bytesToString(outputs.get(logPath));
      const rerunRequested = RERUN_PATTERNS.some((re) => re.test(log));
      // One pass is enough when it left everything as the last compile did. The .aux
      // files do not tell that alone: a list that is printed for the first time, or
      // again, is not in them. Later passes find what the one before wrote.
      const stable =
        pass === 1 && previous ? !changes(before, result.outputs).some(isKept) : aux === lastAux;
      lastAux = aux;
      // A fresh .bbl/.ind must be folded in by at least one more pass.
      if (helpersRan) continue;
      if (stable && !rerunRequested) break;
    }

    exitCode ||= toolError;

    // For xelatex, finalize via xdvipdfmx on the held .xdv.
    if (isXetex && (exitCode === 0 || !halt) && outputs.has(xdvPath)) {
      xdvipdfmxWrapper ??= new Xdvipdfmx(wrapperConfig(opts, 'xdvipdfmx', opts.handles?.xdvipdfmx));
      const r = await xdvipdfmxWrapper.run({
        xdv: xdvPath,
        pdf: pdfPath,
        files: [...materialize(), { path: xdvPath, content: outputs.get(xdvPath)! }],
        ...budget('xdvipdfmx'),
      });
      pushLog(`xdvipdfmx -o ${pdfPath} ${xdvPath}`, r);
      outputs = mergeOutputs(outputs, r.outputs);
      if (r.exitCode !== 0) exitCode = r.exitCode;
    }
  } finally {
    // Wrappers created by this call own their workers; release them. A
    // wrapper wrapping a caller-supplied handle no-ops its dispose().
    await Promise.allSettled(
      [tex, bibtexWrapper, biberWrapper, makeindexWrapper, xdvipdfmxWrapper]
        .filter((w) => w !== null)
        .map((w) => w.dispose()),
    );
  }

  const result: LatexmkResult = {
    success: exitCode === 0 && outputs.has(pdfPath),
    // The second name is for a main file that TeX does not find.
    log: bytesToString(outputs.get(logPath) ?? outputs.get('texput.log')),
    logs,
    exitCode,
    passes: pass,
  };
  const pdf = outputs.get(pdfPath);
  if (pdf) result.pdf = pdf;
  const synctex = outputs.get(synctexPath);
  if (synctex) result.synctex = synctex;
  if (result.success) {
    const files = new Map([...outputs].filter(([path]) => isKept(path)));
    // A tool can have made what the caller has already, and then returned nothing.
    const now = folder();
    const made = [lastBib !== null && bblPath, lastIdx !== null && idxPath];
    if (lastIdx !== null) made.push(indPath);
    for (const path of made) if (path && now.has(path)) files.set(path, now.get(path)!.slice());
    const replaced = new Map<string, Uint8Array>();
    for (const [path, bytes] of files) {
      const old = given.get(path);
      if (old && !same(old, bytes)) replaced.set(path, old.slice());
    }
    result.state = {
      mainTex: opts.mainTex,
      engine: opts.engine,
      files,
      replaced,
      bibliography: lastBib,
      definitions,
    };
  }
  return result;
}

type Files = ReadonlyMap<string, Uint8Array>;

const same = (a: Uint8Array | undefined, b: Uint8Array): boolean =>
  a !== undefined && firstDifference(a, b) < 0;

const changes = (before: Files, after: Files): string[] =>
  [...after].filter(([path, bytes]) => !same(before.get(path), bytes)).map(([path]) => path);

/** Whether nobody changed a generated file since the state was made. */
function isNewest({ files, replaced }: LatexmkState, given: Files): boolean {
  return [...given].every(
    ([path, bytes]) =>
      !files.has(path) || same(files.get(path), bytes) || same(replaced.get(path), bytes),
  );
}

/** Read by LaTeX or a tool, and written by somebody, also if that is the document. */
const SOURCE = /\.(?:bib|bst|sty|cls)$/i;
const NO_TEXT = /\.(?:pdf|png|jpe?g|eps|otf|ttf|pfb)$/i;

/** The files that a filecontents environment writes. */
function embeddedFiles(files: FileInput[], jobname: string): Set<string> {
  const names = new Set<string>();
  const environment = /\\begin\s*\{filecontents\*?\}\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/g;
  for (const file of files) {
    if (NO_TEXT.test(file.path)) continue;
    for (const [, name] of contentToString(file.content).matchAll(environment)) {
      const path = name!.trim().replace(/\\jobname\s*/g, jobname);
      // TeX adds the ending when there is none.
      const full = /\.[^/]*$/.test(path) ? path : `${path}.tex`;
      names.add(safeRelativePath(full) ?? full);
    }
  }
  return names;
}

/**
 * The files that TeX wrote for this document and reads again, as the .aux files name
 * them. By its name alone, main.csv or an .aux file could also be one of the user.
 */
function writtenByTex(files: Files, jobname: string): Set<string> {
  const names = new Set([`${jobname}.aux`]);
  // This also visits the names that are added on the way.
  for (const path of names) {
    if (!path.endsWith('.aux')) continue;
    const lines = bytesToString(files.get(path)).matchAll(/^\\@(input|writefile)\{([^}]*)\}/gm);
    for (const [, command, name] of lines) {
      names.add(command === 'input' ? name! : `${jobname}.${name}`);
    }
  }
  return names;
}

const PREAMBLE = /\\(?:usepackage|RequirePackage|documentclass|PassOptionsTo\w+)/;
const DEFINITION =
  /^.*\\(?:(?:(?:re)?new|provide)(?!page|line|block)|[egx]?def|let(?![a-zA-Z])|(?:New|Renew|Provide|Declare|Define)[A-Z]|use\w*theme|usetikzlibrary|(?:input|include)(?![a-zA-Z])).*$/gm;

/**
 * What an old generated file can stumble over when it changes: preambles, packages, and
 * the lines that define something in the text. Better too much than too little. Of the
 * generated files that lie in the folder only the names count.
 */
function definitionsOf(files: Files, jobname: string): string {
  const found: string[] = [];
  for (const [path, text] of textsOf(files, /./)) {
    if (NO_TEXT.test(path) || /\.(?:bib|bst)$/i.test(path)) continue;
    const isTex = /\.(?:tex|ltx)$/i.test(path);
    if (path.endsWith('.aux') || (path.startsWith(`${jobname}.`) && !isTex && !SOURCE.test(path))) {
      found.push(path);
      continue;
    }
    // A table of numbers defines nothing, and can be large.
    if (!text.includes('\\')) continue;
    const document = text.indexOf('\\begin{document}');
    const whole = document < 0 && (!isTex || PREAMBLE.test(text));
    const preamble = whole ? text : text.slice(0, Math.max(0, document));
    const lines = whole ? [] : (text.slice(preamble.length).match(DEFINITION) ?? []);
    if (preamble || lines.length > 0) found.push(path, preamble, ...lines);
  }
  return found.join('\n');
}

/** Sorted, because the caller may name its files in another order each time. */
function textsOf(files: Files, which: RegExp): [path: string, text: string][] {
  return [...files]
    .filter(([path]) => which.test(path))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, bytes]) => [path, exactly(bytes)]);
}

/** All .aux files: each \\include has one of its own, which the main one only names. */
function auxOf(files: Files): string {
  return textsOf(files, /\.aux$/)
    .map(([path, text]) => `${path}\n${text}`)
    .join('\n');
}

/**
 * What BibTeX sees of the .aux files. Their names belong to it, and so do the lines
 * with which the main one includes the others: they decide about the order.
 */
function citationsOf(files: Files): string {
  const seen = /^\\(?:citation|bibdata|bibstyle|abx@aux@cite|@input)\b.*$/gm;
  return textsOf(files, /\.aux$/)
    .map(([path, text]) => [path, ...(text.match(seen) ?? [])].join('\n'))
    .join('\n');
}

function bibliographyFiles(files: Files): string {
  return textsOf(files, /\.(?:bib|bst)$/i)
    .map(([path, text]) => `\n${path}\n${text}`)
    .join('');
}

function resolveAuto<T extends boolean | 'auto' | undefined>(
  value: T,
  autoFn: () => boolean,
): boolean {
  if (value === true) return true;
  if (value === false) return false;
  return autoFn();
}

function contentToBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? new TextEncoder().encode(content) : content;
}

/** One letter for each byte: two files never look the same, whatever their encoding. */
function exactly(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

function contentToString(content: string | Uint8Array): string {
  if (typeof content === 'string') return content;
  return new TextDecoder('utf-8', { fatal: false }).decode(content);
}

// Matches \usepackage[opts]{biblatex} / \RequirePackage[opts]{biblatex};
// character classes match newlines, so multi-line option lists work.
const BIBLATEX_LOAD = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{\s*biblatex\s*\}/;
const BIBLATEX_PASS_OPTS = /\\PassOptionsToPackage\s*\{([^}]*)\}\s*\{\s*biblatex\s*\}/;
const BACKEND_BIBTEX = /backend\s*=\s*bibtex8?\s*(?:[,\]}]|$)/m;

function usesBiblatex(files: FileInput[]): boolean {
  return files.some((f) => BIBLATEX_LOAD.test(contentToString(f.content)));
}

function biblatexBackendIsBibtex(files: FileInput[]): boolean {
  return files.some((f) => {
    const text = contentToString(f.content);
    const load = BIBLATEX_LOAD.exec(text);
    if (load?.[1] && BACKEND_BIBTEX.test(load[1])) return true;
    const pass = BIBLATEX_PASS_OPTS.exec(text);
    return pass?.[1] !== undefined && BACKEND_BIBTEX.test(pass[1]);
  });
}

/**
 * Public preview of latexmk's bibtex auto-detection. Apps that manage their
 * own EngineHandles (to pass `handles.bibtex` with a configured enginePath)
 * can ask up front whether a compile will invoke bibtexu, instead of
 * duplicating the detection heuristics.
 */
export function willRunBibtex(files: FileInput[]): boolean {
  return detectBibtex(files, usesBiblatex(files));
}

/** Same preview for biber: default-backend biblatex documents. */
export function willRunBiber(files: FileInput[]): boolean {
  return usesBiblatex(files) && !biblatexBackendIsBibtex(files);
}

function detectBibtex(files: FileInput[], biblatexMode: boolean): boolean {
  // biblatex docs: bibtexu can process the aux only for backend=bibtex
  // setups (biblatex also aliases \bibliography to \addbibresource, so the
  // classic marker alone must NOT trigger bibtexu on a biber-backend doc).
  // The default biber backend is left alone until biber.wasm ships.
  if (biblatexMode) return biblatexBackendIsBibtex(files);
  // Classic bibtex: `\bibliography{…}` writes the aux bibtexu processes.
  return files.some((f) => contentToString(f.content).includes('\\bibliography{'));
}

function detectMakeindex(files: FileInput[]): boolean {
  return files.some((f) => {
    const text = contentToString(f.content);
    return text.includes('\\makeindex') || text.includes('\\printindex');
  });
}

function bytesToString(bytes: Uint8Array | undefined): string {
  if (!bytes) return '';
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function mergeOutputs(
  base: Map<string, Uint8Array>,
  add: Map<string, Uint8Array>,
): Map<string, Uint8Array> {
  for (const [k, v] of add) base.set(k, v);
  return base;
}

/**
 * Options for one wrapper: a caller-supplied handle wins; otherwise the
 * engine is built from `engineConfig`, which is the only way this driver can
 * know where the engine's .wasm lives.
 */
function wrapperConfig(
  opts: LatexmkOptions,
  id: EngineId,
  handle: EngineHandle | undefined,
): EngineWrapperConfig {
  if (handle) return { engine: handle };
  const config =
    typeof opts.engineConfig === 'function' ? opts.engineConfig(id) : (opts.engineConfig ?? {});
  const { useWorker: _useWorker, ...wrapperSafe } = config;
  return {
    ...wrapperSafe,
    ...(opts.verbose ? { verbose: opts.verbose } : {}),
  };
}

type EngineWrapperConfig = Omit<EngineConfig, 'useWorker'> & { engine?: EngineHandle };

function buildTexEngine(opts: LatexmkOptions): PdfLatex | XeLatex | LuaLatex {
  const config = wrapperConfig(opts, opts.engine, opts.handles?.tex);
  if (opts.engine === 'pdflatex') return new PdfLatex(config);
  if (opts.engine === 'xelatex') return new XeLatex(config);
  return new LuaLatex(config);
}
