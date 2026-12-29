# texlive-wasm

TeX Live 2026 as WebAssembly, with a TypeScript API. It turns LaTeX into PDF in the browser, or in a
Tauri or Capacitor app: on the user's device, without a compile server and without an installed TeX.
It is for developers who want LaTeX in an app of their own.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/live%20demo-sokolmarek.github.io%2Ftexlive--wasm-2f3e55)](https://sokolmarek.github.io/texlive-wasm/)

**What works:** pdfLaTeX, XeLaTeX and LuaLaTeX, bibliographies with BibTeX and biber, indexes, and
`latexmk()`, which runs them together. After an edit, pdfLaTeX goes on from the edited place instead
of the first page. The [demo](https://sokolmarek.github.io/texlive-wasm/) runs every engine in your
browser.

**What does not:**

- Node and WASI. `createEngine()` throws where there are no Web Workers.
- Jumps between the source and the PDF. The engines write SyncTeX files, but the parser gives only
  their list of input files; `forward()` and `reverse()` return nothing yet.
- Shell escape (`\write18`), and with it packages such as minted.

**State:** alpha. The API can still change between versions, so [pin an exact one](#versions).

## Install

```bash
npm install --save-exact @typeward/texlive-wasm
npx @typeward/texlive-wasm download-assets --assets pdflatex-emscripten,texmf-core-pdflatex
```

The npm package has only the TypeScript wrapper and this command. The command downloads the
engine and a bundle of LaTeX packages, 31 MB together, from the
[release](https://github.com/sokolmarek/texlive-wasm/releases) of the same version, and puts them
into `public/texlive-wasm/`. Serve that folder with your app. No special headers are needed.

Then, in a page:

```ts
import { PdfLatex } from '@typeward/texlive-wasm';

// Full URLs, because the worker that loads the files has an address of its own.
const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;

const pdflatex = new PdfLatex({
  enginePath: asset('pdflatex/emscripten/pdflatex.wasm'),
  bundleUrl: asset('texmf-core-pdflatex.tar.gz'),
});

const result = await pdflatex.compile({
  mainTex: 'main.tex',
  files: [
    {
      path: 'main.tex',
      content: String.raw`
        \documentclass{article}
        \begin{document}
        Hello from TeX Live on WebAssembly.
        \end{document}
      `,
    },
  ],
});

const pdf = result.outputs.get('main.pdf');
if (result.exitCode === 0 && pdf) {
  const frame = document.createElement('iframe');
  frame.src = URL.createObjectURL(new Blob([pdf.slice()], { type: 'application/pdf' }));
  document.body.append(frame);
} else {
  console.error(result.log);
}
```

Keep `pdflatex` for the next compile: loading the engine is the slow part.
`await pdflatex.dispose()` frees its memory.

The browser has to know module workers and `DecompressionStream`: Chrome and Edge 102, Firefox 114,
Safari 16.4, or later.

### With Vite

Vite needs three settings (tried with versions 5 to 8):

```ts
// vite.config.ts
import { defineConfig } from 'vite';

// Vite marks .tar.gz files as compressed for the transfer. The browser then unpacks them
// before the library does, which fails.
const headers = { 'Content-Encoding': 'identity' };

export default defineConfig({
  server: { headers },
  preview: { headers },
  // Up to Vite 7, whose dev server loses the worker otherwise.
  optimizeDeps: { exclude: ['@typeward/texlive-wasm'] },
});
```

Any other server has to send the bundles without `Content-Encoding: gzip` too. A path such as
`/texlive-wasm/…` instead of a full URL fails in Vite's dev server.

## Engines

Built from [TeX Live 2026](https://www.tug.org/texlive/) (`branch2026`, commit `fb61589266`), one
`.wasm` file for each:

| Engine    | File             | Size   | What else it needs                                                              |
| --------- | ---------------- | ------ | ------------------------------------------------------------------------------- |
| pdfLaTeX  | `pdflatex.wasm`  | 1.7 MB | `texmf-core-pdflatex`                                                           |
| XeLaTeX   | `xelatex.wasm`   | 2.8 MB | `texmf-core-xelatex`, the data of ICU (78.2), and xdvipdfmx for the PDF         |
| LuaLaTeX  | `lualatex.wasm`  | 4.8 MB | `texmf-core-lualatex`. It is LuaHBTeX 1.24.0, with the fonts of luaotfload      |
| BibTeXu   | `bibtexu.wasm`   | 877 KB | `texmf-core-pdflatex` for the styles, also with XeLaTeX; the data of ICU        |
| biber     | `biber.wasm`     | 9.1 MB | `biber-vfs.tar.gz` (14 MB) instead of a TeX tree. It is biber 2.19 on Perl 5.42 |
| xdvipdfmx | `xdvipdfmx.wasm` | 765 KB | the bundle of XeLaTeX                                                           |
| makeindex | `makeindex.wasm` | 193 KB | `texmf-core-pdflatex`, for an index style                                       |

The data of ICU is `icudt78l.dat` (22 MB, 10 MB to download), given as `icuDataUrl`. Without it
XeLaTeX and BibTeXu end with exit code 3; the others do not need it, but load it when they get it. The `.bbl` files of biber are byte-identical to those of
the native program.

## Assets

```bash
# everything of the release, about 340 MB, into ./public/texlive-wasm/
npx @typeward/texlive-wasm download-assets

# a part, into a folder of your choice
npx @typeward/texlive-wasm download-assets --assets xelatex-emscripten,xdvipdfmx-emscripten,texmf-core-xelatex,icudt78l.dat ./static/texlive
```

`--assets` takes the names in the `checksums.json` of the release, with or without `.tar.gz`. The
command checks every download against the SHA-256 there and unpacks it.

The TeX tree comes in bundles, so that an app loads no more than it needs:

| Bundle                            | Size         | What is in it                                                               |
| --------------------------------- | ------------ | --------------------------------------------------------------------------- |
| `texmf-core-<engine>.tar.gz`      | 30 to 40 MB  | LaTeX, the packages that most documents load, the format                    |
| `texmf-languages-pdflatex.tar.gz` | 8 MB         | babel files, fonts and bibliography styles for languages other than English |
| `texmf-pdflatex.tar.gz`           | about 145 MB | all that pdfLaTeX, BibTeX and makeindex can read                            |
| `texmf.tar.gz`                    | about 200 MB | everything, for every engine                                                |

`texmf-pdflatex` contains the two bundles for pdfLaTeX, and `texmf` contains all the others.
Without `--assets` the command therefore skips `texmf-pdflatex` and `texmf-languages-pdflatex`.
The core bundles for XeLaTeX and LuaLaTeX have neither fontspec nor the styles of BibTeX and
makeindex; `texmf` has them.

What you get:

```
public/texlive-wasm/
├── <engine>/emscripten/<engine>.{js,wasm}   # with NOTICE and LICENSE.TL
├── biber/emscripten/biber-vfs.tar.gz        # the `bundleUrl` of biber
├── icudt78l.dat                             # the `icuDataUrl` of xelatex and bibtexu
├── texmf-core-<engine>.tar.gz               # the `bundleUrl` of an engine
├── texmf.tar.gz                             # the same, with everything
└── texmf/                                   # the bundles unpacked, 500 MB with everything
```

Only [TauriFS](#tauri) and a CDN of your own read the unpacked `texmf/`. An app that loads
bundles by URL does not have to ship it.

## Usage

### References, bibliography, index

`latexmk()` runs the TeX engine as often as the document needs, with BibTeX or biber, makeindex
and xdvipdfmx in between. Each of them is an engine with files of its own, and `engineConfig` says
where they are:

```ts
import { createEngine, latexmk } from '@typeward/texlive-wasm';
import type { EngineId, FileInput, LatexmkState } from '@typeward/texlive-wasm';

const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;
const config = (id: EngineId) => ({
  enginePath: asset(`${id}/emscripten/${id}.wasm`),
  bundleUrl: asset(
    id === 'biber' ? 'biber/emscripten/biber-vfs.tar.gz' : 'texmf-core-pdflatex.tar.gz',
  ),
  ...(id === 'bibtexu' && { icuDataUrl: asset('icudt78l.dat') }),
});

// Kept from one compile to the next. The other engines start when a document needs them.
const tex = await createEngine('pdflatex', config('pdflatex'));
let previous: LatexmkState | undefined;

async function compile(files: FileInput[]) {
  const result = await latexmk({
    engine: 'pdflatex',
    mainTex: 'paper.tex',
    files, // paper.tex, refs.bib, pictures
    handles: { tex },
    engineConfig: config,
    previous,
    timeoutMs: 120_000, // for all passes and tools together
  });
  if (result.state) previous = result.state;
  return result; // success, pdf, log, passes
}
```

What a document needs is read from its source; `bibtex`, `biber` and `makeindex` set it by hand.
For `xelatex` and `lualatex` use `texmf.tar.gz`, or give that engine (and xdvipdfmx) its own core
bundle and leave the other tools with the one of pdfLaTeX.

**`previous`** is the `state` of the last compile of the same project. The references and the
bibliography are known then, and an edit that does not change them takes one pass instead of three.

- It has the files that TeX and its tools generate and read again (`.aux`, `.toc`, `.bbl`, `.ind`
  and the like), and what the bibliography was made from. It is plain data, which can be stored, in
  IndexedDB for example.
- It has no sources, not even a `.bib` or `.sty` that the document itself writes. Those come from
  `files` and from the document every time.
- When the first pass fails, the compile starts once more without it.
- After an error there is no `state`. Go on with the last one.

`createEngineManager()` keeps several engines: it starts one on first use, keeps up to three
(`maxLiveEngines`), and never stops one that is at work.

### Fast recompiles

pdfLaTeX remembers states of a compile while its handle lives. The next run goes on from the last
state that an edit did not touch, and gives the same pages as a run from the start. There is nothing
to call: keep the handle, and run it again with the same arguments and the same list of files.
`latexmk()` with `handles`, as above, profits from it as well. Previews come from `run()`:

```ts
const controller = new AbortController();
const run = await tex.run({
  args: ['-interaction=nonstopmode', '-synctex=1', 'book.tex'],
  files,
  // The pages that are done, long before the whole document is.
  previewPage: pageOnScreen,
  onPreview: ({ pdf, pages }) => show(pdf, pages),
  onProgress: ({ output, pages }) => report(output, pages),
  signal: controller.signal,
});
run.reused; // 0 to 1: the share of the work that was taken over
```

One pass over a book of 275 pages with 58 TikZ pictures and 174 numbered equations, on a mid-range
Android tablet and on a desktop:

|                                     | Tablet | Desktop |
| ----------------------------------- | ------ | ------- |
| every page from the start           | 32 s   | 10 s    |
| edit in the middle: the edited page | 1.9 s  | 0.2 s   |
| edit in the middle: the whole book  | 18 s   | 5.8 s   |
| edit near the end: the whole book   | 6 s    | 1 s     |

- A run that goes on keeps the time of the first run, in `\time` and in the dates of the PDF. On a
  new day it starts from the first page.
- `EngineConfig.restorePoints` sets the memory for the states (160 MB by default), or turns them
  off.
- `signal` stops a run between two commands of TeX. The handle stays usable, and the next run goes
  on where this one stopped. A macro that never ends can only be stopped together with the engine;
  `isReady()` tells which of the two it was.
- `maxOutputBytes` stops a macro that prints without end before it fills the memory.
- `tex.addFiles()` adds packages to the tree of a running engine.
- A preview is a complete PDF of the first pages. What LaTeX writes at the very end is missing in
  it, such as the transparency of TikZ.
- XeLaTeX and LuaLaTeX always start with the first page.

### Languages, packages and fonts

The core bundles are for English. The languages bundle goes next to one of them:

```ts
import { createBundleFs, createEngine } from '@typeward/texlive-wasm';

const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;

const pdflatex = await createEngine('pdflatex', {
  enginePath: asset('pdflatex/emscripten/pdflatex.wasm'),
  bundleUrl: asset('texmf-core-pdflatex.tar.gz'),
  vfs: [await createBundleFs({ bundleUrl: asset('texmf-languages-pdflatex.tar.gz') })],
});
```

The packages are those of TeX Live 2023, although the engines are newer: the LaTeX packages of
Ubuntu 24.04, and from the archives of TeX Live what these lack (hyphenation patterns, languages,
the classes of publishers, fonts).

- Languages whose patterns are only under a GNU licence do not break words, Hungarian for example.
  Czech and Slovak do ([License](#license)).
- Fonts that exist only as Metafont sources (bbm, for example) do not work, because nothing here
  can draw them. Latin Modern stands in for the T1 fonts of cm-super.
- Cyrillic and Vietnamese come from CM Unicode, Greek from the CB fonts, all of them at one design
  size.

### Arguments of your own

`createEngine()` gives an engine that takes the arguments of the program. XeTeX cannot start
xdvipdfmx here, so ask it for the `.xdv` file; `latexmk({ engine: 'xelatex' })` does both steps.

```ts
import { createEngine } from '@typeward/texlive-wasm';

const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;

const xelatex = await createEngine('xelatex', {
  enginePath: asset('xelatex/emscripten/xelatex.wasm'),
  bundleUrl: asset('texmf-core-xelatex.tar.gz'),
  icuDataUrl: asset('icudt78l.dat'),
});

const run = await xelatex.run({
  args: ['-no-pdf', '-interaction=nonstopmode', '-halt-on-error', 'doc.tex'],
  files: [
    { path: 'doc.tex', content: '\\documentclass{article}\\begin{document}Hi\\end{document}' },
  ],
});
console.log(run.exitCode, run.outputs.get('doc.xdv'));
await xelatex.dispose();
```

### Tauri

A Tauri app can ship the whole TeX tree as a resource and read single files from it. The engine
and a core bundle are loaded by URL as everywhere else; `TauriFS` is asked for what the bundle
lacks:

```ts
import { createEngine } from '@typeward/texlive-wasm';
import { withTauriFs } from '@typeward/texlive-wasm/tauri';
import { BaseDirectory } from '@tauri-apps/plugin-fs';

const asset = (path: string) => new URL(`texlive-wasm/${path}`, document.baseURI).href;

const pdflatex = await withTauriFs(
  (vfs) =>
    createEngine('pdflatex', {
      vfs,
      enginePath: asset('pdflatex/emscripten/pdflatex.wasm'),
      bundleUrl: asset('texmf-core-pdflatex.tar.gz'),
    }),
  { texmfRoot: 'texlive-wasm/texmf', baseDir: BaseDirectory.Resource },
);
```

It needs the plugin `@tauri-apps/plugin-fs` with the permission to read that folder. TeX names one
missing file at a time, so a package that loads others needs more than the one round that a run
has by default: `run({ …, lazyFetch: { maxRetries: 5 } })`.
[docs/tauri-mobile.md](./docs/tauri-mobile.md) has the configuration, and what matters on phones
and tablets. [`examples/tauri/`](./examples/tauri/) is a small app with SolidJS and Tauri 2.

## API

```ts
import {
  createEngine, // one engine: run({ args, files }), addFiles(), isReady(), dispose()
  createEngineManager, // starts, keeps and stops several engines
  latexmk, // as many passes and tools as a document needs
  PdfLatex, // typed options for one engine, as in the first example
  XeLatex,
  LuaLatex,
  Bibtexu,
  Biber,
  Makeindex,
  Xdvipdfmx,
  createBundleFs, // a second bundle, for `vfs`
  createSynctex, // the input files named in a .synctex(.gz)
  loadManifest, // reads a tex-packages.json
} from '@typeward/texlive-wasm';

import { createTauriFs, isTauri, withTauriFs } from '@typeward/texlive-wasm/tauri';
```

The types describe every option. `EngineHandle` has a new method in 0.2.5, `addFiles`: code that
implements the interface by itself, such as a test double, has to add it.

An engine looks for a file of the TeX tree in this order:

1. the bundle, in memory;
2. the backends in `EngineConfig.vfs`. Without any, the browser's private file system (OPFS), and
   then `cdnBaseUrl` if it is set.

## Which files are trusted

A bundle is all of the TeX that the engine runs, so the library does not load one that nothing
vouches for:

- **Bundles** come from the origin of the app, or have a SHA-256: `EngineConfig.bundleSha256`, or
  `coreBundleSha256` in a manifest. The digest of every bundle is in the `checksums.json` of its
  release. A bundle from another origin without a digest throws.
- **Files from a CDN or the cache** are checked against the digests in a manifest, and a wrong file
  counts as missing. `cdnBaseUrl` without a readable `manifestUrl` throws. A release has no
  manifest; [make one](./docs/development.md#a-manifest-for-a-cdn) for the tree on your CDN.
- **Archives** have a limit for the download, the unpacked size and the number of files. Entries
  that lead out of the tree, and second ones of the same name, are dropped.

`EngineConfig.allowUnverifiedAssets: true` turns the first two checks off. It is for development
only.

## Versions

**The npm version, the tag of the release and the version in its `checksums.json` are always the
same.** `download-assets` takes the assets of the installed version and refuses others
(`--allow-version-mismatch` turns that into a warning). An engine and a wrapper of different
versions are not supported together: the format in a bundle fits only the engine that made it.

Pin an exact version, without `^` or `~`, so that wrapper and assets cannot drift apart.

As long as there is no stable version, a prerelease is published as `latest`, and a plain
`npm install` gives the newest alpha. Once there is one, `latest` is the newest stable version and
prereleases are found under `next`.

## Development

[docs/development.md](./docs/development.md) has the layout of the repository, how to add a
package to the TeX tree, and how a release is made.

## License

The wrapper in `src/` and the command are under the [MIT licence](LICENSE). What
`download-assets` fetches keeps the licences of its authors:

- **Engines:** those of TeX Live, among them the GPL for pdfTeX, which is
  [modified here](./engine/patches/README.md). Each archive has a `NOTICE` and TeX Live's
  `LICENSE.TL`.
- **TeX bundles:** many packages, each under its own licence: mostly the LPPL, for fonts often the
  OFL, the GUST Font License or Apache 2.0. Every bundle has the folder `texmf/licenses` with the
  texts, a `NOTICE` and a list of the added packages. If you pass a bundle on, leave that folder in
  it. For hyphenation patterns the header of the pattern file counts: the list has no licence for
  them, or that of a whole collection.

Some files in the bundles are under the GPL:

- Of what is added to the packages of Ubuntu, only the Czech and Slovak hyphenation patterns, and
  some fonts of newtx and newpx (maths symbols and italics made from txfonts and GNU FreeFont).
- In the packages of Ubuntu themselves, fonts such as URW, txfonts and pxfonts, and pgfplots.

The `NOTICE` has the folders of these files, and names a few others that may not be distributed for
money.
