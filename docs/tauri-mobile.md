# texlive-wasm inside Tauri 2 mobile apps (iOS + Android)

How to use the library in a Tauri 2 app on Android and iOS that works offline, and
the limits of the platforms that shaped it. `examples/tauri/` is a small app for
the desktop with the same parts.

## Why it works at all: single-threaded engines

Every engine is single-threaded wasm: no SharedArrayBuffer, no
`crossOriginIsolated`. Android System WebView cannot reliably provide
cross-origin isolation, so a build with threads would not start there. Do not
turn `ENABLE_THREADS` on for mobile targets.

Consequently you need **no COOP/COEP headers** anywhere: not in
`tauri.conf.json`, not in the vite dev server, and no service worker.

## Device floors

| Platform | Floor                               | Reason                                                                            |
| -------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| iOS      | **16.4**                            | `DecompressionStream('gzip')` (bundle unpack) needs 16.4; module workers need 15+ |
| Android  | minSdk 24, **System WebView ≥ 102** | ES-module workers 80+, DecompressionStream 80+, OPFS sync handles 102+            |

Ship bundles as **gzip, not brotli**: WebKit has no
`DecompressionStream('br')`.

## Where the files go

Tauri has two kinds of storage, and the files have to be in the right one:

1. **Assets of the webview (`frontendDist`)** have a URL. The page and its workers
   can `fetch()` and `import()` them, which is how the engines and the bundles are
   loaded. So these have to be here:
   - `<engine>/emscripten/<engine>.{js,wasm}` for each engine that you use, and
     `biber/emscripten/biber-vfs.tar.gz` for biber
   - `texmf-core-<engine>.tar.gz`, the core bundle of pdfLaTeX, XeLaTeX or LuaLaTeX.
     The one of pdfLaTeX also serves BibTeXu and makeindex
   - `texmf-languages-pdflatex.tar.gz` (8 MB) for documents in other languages than
     English
   - `icudt78l.dat` for XeLaTeX and BibTeXu
2. **Resources of the bundle (`$RESOURCE`)** have no URL, only
   `@tauri-apps/plugin-fs` reads them. This is the place for the **full TeX tree**,
   unpacked. `TauriFS` (`@typeward/texlive-wasm/tauri`) reads single files from it.

`npx @typeward/texlive-wasm download-assets` gets all of them. Do not leave the
unpacked `texmf/` in `public/`, or the app has it twice.

```json
// tauri.conf.json
"bundle": { "resources": { "path/to/texmf": "texmf" } }
```

```json
// capabilities: read-only access to the tree
{ "identifier": "fs:allow-read-file", "allow": [{ "path": "$RESOURCE/texmf/**" }] }
```

With pdfLaTeX alone, `texmf-pdflatex.tar.gz` is the tree without what only the
other engines read. An app can also download it later, and hand over the files that
a document needs with `engine.addFiles()`. They last as long as that engine. When a
manager had to stop it for another one, add them again, or give them as a backend in
`vfs` from the start.

Do not unpack to `$APPDATA` at the first launch, unless reading the resources
turns out to be slow: reading in place needs no time then, and no second copy.

## Engine configuration

URLs have to be **absolute**, because the worker has an address of its own. Here
all files are in `texlive-wasm/` of the webview assets:

```ts
import { createEngineManager } from '@typeward/texlive-wasm';
import type { EngineConfig, EngineId } from '@typeward/texlive-wasm';

const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;

// The engines without a bundle of their own work on the output of another one.
const BUNDLES: Record<EngineId, string> = {
  pdflatex: 'texmf-core-pdflatex.tar.gz',
  xelatex: 'texmf-core-xelatex.tar.gz',
  lualatex: 'texmf-core-lualatex.tar.gz',
  xdvipdfmx: 'texmf-core-xelatex.tar.gz',
  bibtexu: 'texmf-core-pdflatex.tar.gz',
  makeindex: 'texmf-core-pdflatex.tar.gz',
  biber: 'biber/emscripten/biber-vfs.tar.gz',
};

const config = (id: EngineId): EngineConfig => ({
  enginePath: asset(`${id}/emscripten/${id}.wasm`),
  bundleUrl: asset(BUNDLES[id]),
  // For these two only: every engine that gets it loads the 22 MB.
  ...((id === 'xelatex' || id === 'bibtexu') && { icuDataUrl: asset('icudt78l.dat') }),
});

const manager = createEngineManager({
  // One live engine: each worker holds its TeX tree and the memory of its wasm.
  maxLiveEngines: 1,
  config,
});
```

With the full tree in the resources, TauriFS has what the core bundle lacks:

```ts
import { createEngine } from '@typeward/texlive-wasm';
import { withTauriFs } from '@typeward/texlive-wasm/tauri';
import { BaseDirectory } from '@tauri-apps/plugin-fs';

const engine = await withTauriFs(
  (vfs) => createEngine('pdflatex', { ...config('pdflatex'), vfs }),
  { texmfRoot: 'texmf', baseDir: BaseDirectory.Resource },
);
```

Without it, the languages bundle is a second backend:

```ts
import { createBundleFs, createEngine } from '@typeward/texlive-wasm';

const engine = await createEngine('pdflatex', {
  ...config('pdflatex'),
  vfs: [await createBundleFs({ bundleUrl: asset('texmf-languages-pdflatex.tar.gz') })],
});
```

TeX stops at the first file that it cannot find. The engine then asks the backends
for it and starts again, once by default. A package that loads others needs more
rounds, which are cheap with local files:

```ts
await engine.run({
  args: ['-interaction=nonstopmode', 'main.tex'],
  files,
  lazyFetch: { maxRetries: 5 },
});
```

A document that needs N files from outside the core bundle takes up to N rounds.
When that happens often, the core bundle lacks something:
`node scripts/smoke-tiered.mjs <engine>` compiles with the core bundle alone and
prints every file that came from elsewhere.

## Memory budget

A live engine takes about as much memory as its unpacked TeX tree and its wasm heap
together. The core bundle is 73 MB unpacked, the full tree 500 MB, so only the first
fits well into the limits of WKWebView.

- `maxLiveEngines: 1` on phones; 2 on tablets at most.
- pdfLaTeX uses up to 160 MB to remember states of a compile, which is what makes
  the next one fast. `restorePoints: { maxBytes }` lowers that.
- Leave `persistTexmfVar` on (default): the font database of luaotfload survives
  between runs. Building it takes seconds.
- Leave `lazyTds` on (default): the TeX tree stays outside the wasm heap, and a file
  is copied only when the engine reads it. "materializing the TeX tree eagerly" in
  the console means that the engine is too old for that. It works all the same, but
  with a full copy of the tree for each engine.
- Catch `EngineOutOfMemoryError` (stable `error.name` across the worker
  boundary): dispose idle engines via the manager and retry once.
- On iOS, surface `didReceiveMemoryWarning` from Swift as a Tauri event and
  call `manager.dispose()` for idle engines when it fires.

## Compiling untrusted documents

TeX is a programming language. A document from someone else (a shared project, a
downloaded template) can loop forever, recurse until the heap is gone, or write
files until the memory is full. None of that gets out of the wasm sandbox (there is
no `\write18`: shell escape is off and `fork` is `ENOSYS`), but on a phone a compile
without a limit means an app that does not react and a hot battery.

- Every typed wrapper stops a run after 5 minutes (`DEFAULT_RUN_TIMEOUT_MS`). Lower
  that with `timeoutMs` for untrusted input; `0` removes it. `latexmk` keeps this
  limit for each run, and its own `timeoutMs` is for the _whole pipeline_, so extra
  passes cannot extend it. `run()` of an engine has no limit by default.
- Pass an `AbortSignal` to let the user cancel a compile.
- pdfLaTeX stops between two commands and its handle lives on. The other engines,
  and a macro that never ends, can only be stopped with their worker. The handle from
  `createEngine()` is dead then (`isReady()` is false), and you create a new one. A
  manager does that by itself at the next run.
- Set `maxOutputBytes`, so that a macro that prints without end stops before the
  memory is full.
- The unpacked size of a bundle is capped (`MAX_DECOMPRESSED_BYTES`, 512 MiB), so a
  malformed or hostile archive cannot expand without bound.

## Performance notes

- The worker compiles each engine's wasm **once** and reuses the module for
  every run, because WKWebView has no code cache. Keep handles alive across
  compiles; do not create and dispose one per run.
- After an edit pdfLaTeX goes on from the last state that the edit did not touch.
  That only works while the arguments and the list of files stay the same, so do not
  add an option for one pass. Such a run keeps the time of the first run; on a new
  day it starts from the first page.
- Show `onPreview`, with `previewPage` set to the page on screen: in a book of 275
  pages the edited page is there after 2 seconds, the whole book after up to 18.
- Store the `state` that `latexmk` returns, and give it as `previous` after a restart
  of the app. The first compile then takes one pass instead of three.
- The first run of an engine waits until its bundle is unpacked; later runs use the
  same files. On a mobile CPU the first compile takes several times as long as the
  next ones.
- `run()` hands back what the engine wrote, not the images and fonts that you passed
  in.
- The worker regenerates the kpathsea `ls-R` database per run and sets
  `TEXMFDBS`, so file lookups are hash hits even after lazy fetches.

## Lifecycle / background kills

When the system ends the process of the webview, only the running compile and the
remembered states are lost: the next compile starts at the first page. Save the
user's document on every edit; after the reload, open it and compile again. The
engines are gone too, and a manager starts them when they are needed.

## App size

The engines without biber are 11 MB, biber 23 MB, the ICU data 22 MB, and the core
bundles 30 to 40 MB each, all in the webview assets. The core bundle of pdfLaTeX is
enough for most theses, papers and slides. The full tree is about 145 MB to download
for pdfLaTeX (`texmf-pdflatex.tar.gz`) and 200 MB for every engine, 500 MB unpacked.
An app can also download it when a document needs a package that the core lacks.
