# texlive-wasm

> Pre-alpha. The wrapper API and CLI are stable enough to build against; the
> engine release tarballs are produced from a hard fork of TeX Live 2026.

Run TeX Live in WebAssembly. Compiles LaTeX → PDF in the browser and in a
Tauri / Capacitor mobile app, with one `.wasm` per engine.

**Runtime support today:** anywhere a Web Worker runs — browsers, the Tauri
WebView, Capacitor. **Node and the WASI edge are not implemented:** the same
C sources do build a WASI target, but the wrapper has no in-process runner
for it, so `createEngine()` throws outside a Worker-capable host. Treat that
target as experimental and unpublished (see the table below).

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/live%20demo-sokolmarek.github.io%2Ftexlive--wasm-2f3e55)](https://sokolmarek.github.io/texlive-wasm/)

**[Try it in your browser →](https://sokolmarek.github.io/texlive-wasm/)** — all seven
engines, compiled client-side, no server.

## Engines

Built against [TeX Live 2026](https://www.tug.org/texlive/) (`branch2026`,
commit `fb61589266`):

| Engine          | Artifact                   | Size   | Status                                                                                                |
| --------------- | -------------------------- | ------ | ----------------------------------------------------------------------------------------------------- |
| pdfLaTeX        | `pdflatex.wasm`            | 1.7 MB | compiles books of hundreds of pages, and [goes on from an edit](#fast-recompiles)                     |
| XeLaTeX         | `xelatex.wasm`             | 2.8 MB | compiles, with xdvipdfmx for the PDF; ICU 78.2 wired                                                  |
| LuaLaTeX        | `lualatex.wasm`            | 4.8 MB | LuaHBTeX 1.24.0 compiles, with the fonts of luaotfload                                                |
| BibTeXu         | `bibtexu.wasm`             | 877 KB | runs; needs the ICU data (`icuDataUrl`)                                                               |
| biber           | `biber.wasm` (+14 MB VFS)  | 9.1 MB | biber 2.19 on Perl 5.42 — `.bbl` output byte-identical to native                                      |
| xdvipdfmx       | `xdvipdfmx.wasm`           | 765 KB | runs                                                                                                  |
| makeindex       | `makeindex.wasm`           | 192 KB | runs                                                                                                  |
| pdfLaTeX (WASI) | `pdflatex.wasm` (wasi-sdk) | 2.0 MB | **not implemented** — the artifact builds locally, but no JS runner drives it and it is not published |

SyncTeX is built into every engine. The JS parser in `src/synctex/`
currently extracts the input-file list only; `forward()` and `reverse()`
return an empty list — position lookup is scheduled for Phase 4.

## Install

```bash
npm install @typeward/texlive-wasm
```

The npm package ships only the JS/TS wrapper (`dist/`) and the CLI.
**Engine `.wasm` files are not in the package** — they live on GitHub
Releases as compressed tarballs. Fetch them in a postinstall step or on
first run:

```bash
# default → ./public/texlive-wasm/
npx @typeward/texlive-wasm download-assets

# or specify a destination + pinned tag
npx @typeward/texlive-wasm download-assets --tag v0.1.0-alpha.0 ./static/texlive

# or a subset (skip 100 MB of TDS if you ship your own); names match
# checksums.json keys, the .tar.gz/.gz suffix may be omitted
npx @typeward/texlive-wasm download-assets --assets pdflatex-emscripten,icudt78l.dat
```

The TeX tree comes in several bundles, so that an app loads no more than it needs:

| Bundle                            | Size        | What is in it                                                               |
| --------------------------------- | ----------- | --------------------------------------------------------------------------- |
| `texmf-core-<engine>.tar.gz`      | 29 to 37 MB | LaTeX, the packages that most documents load, the format                    |
| `texmf-languages-pdflatex.tar.gz` | 7 MB        | babel files, fonts and bibliography styles for languages other than English |
| `texmf-pdflatex.tar.gz`           | 138 MB      | all that pdfLaTeX, BibTeX and makeindex can read                            |
| `texmf.tar.gz`                    | 190 MB      | everything, for every engine                                                |

The last two contain the ones before them. Without `--assets` the CLI skips
`texmf-pdflatex` and `texmf-languages-pdflatex`, because `texmf` has their files.

The CLI looks up `https://github.com/sokolmarek/texlive-wasm/releases/download/<tag>/checksums.json`,
verifies SHA-256 of every downloaded blob against it, and unpacks the
`tar.gz` files into the destination.

Layout produced by `download-assets ./public/texlive-wasm/`:

```
public/texlive-wasm/
├── pdflatex/emscripten/pdflatex.{js,wasm,wasm.br,wasm.gz}
├── xelatex/emscripten/xelatex.{js,wasm,...}
├── lualatex/emscripten/lualatex.{js,wasm,...}
├── bibtexu/emscripten/bibtexu.{js,wasm,...}
├── xdvipdfmx/emscripten/xdvipdfmx.{js,wasm,...}
├── makeindex/emscripten/makeindex.{js,wasm,...}
├── icudt78l.dat          # ICU locale data (for xelatex + bibtexu)
└── texmf/                # TDS tree (optional; ~490 MB unpacked for the full one)
```

## Version contract

One rule: **the wrapper's npm version, the engine-assets release tag, and
the manifest version are always the same.** `texlive-wasm@0.2.0` on npm
pairs with GitHub Release `v0.2.0`, and `npx @typeward/texlive-wasm download-assets`
defaults to exactly that tag (`v<package.json version>`).

Engine assets are only guaranteed to work with the same-version wrapper.
The SHA-256 checks against `checksums.json` enforce integrity; the version
rule enforces compatibility — mixing a wrapper from one release with
assets from another is unsupported.

The rule is enforced, not just documented. `download-assets` compares the
wrapper's version, the release tag and the `version` field inside that
release's `checksums.json`, and refuses to install a mismatched set
(`--allow-version-mismatch` downgrades it to a warning). `pack-release.mjs`
refuses to stamp a `checksums.json` under a version `package.json` does not
carry, and the release workflow rejects a tag that does not match
`package.json`.

Downstream apps (the Typeward app included) should pin an exact version —
`"@typeward/texlive-wasm": "0.2.5-alpha"`, no `^`/`~` — so the wrapper and its
assets can never drift apart across installs.

npm dist-tags follow the release channel: stable versions publish as `latest`,
`-alpha`/`-beta` prereleases under `next`.

**While the package is pre-1.0 there is no stable release yet, so `latest`
points at the current prerelease** — npm requires a `latest` tag and sets it on
the first publish, so a bare `npm install @typeward/texlive-wasm` resolves the
alpha today. The moment a stable version ships it takes over `latest` and
prereleases are reachable only via `@next`. Pin exactly and you are unaffected
either way.

## Asset integrity

A TDS bundle is the entire TeX tree the engine executes — its formats, its
config, every package a document can `\input`. The library therefore refuses
to load one it cannot pin:

- **Bundles** must either be same-origin (the app serving its own assets,
  including Tauri resources) or carry a SHA-256 — `coreBundleSha256` in the
  manifest, or `EngineConfig.bundleSha256`. A cross-origin bundle with no
  digest throws.
- **CDN and cached files** are checked against the manifest's per-file
  `sha256` on the way out of FetchFS and the OPFS cache; a mismatch is
  reported as a miss, never as bytes the engine sees. Setting `cdnBaseUrl`
  without a readable `manifestUrl` throws for the same reason.
- **Archives** are bounded (compressed size, expanded size, entry count) and
  every entry name is confined to the tree — `..`, absolute and duplicate
  entries are dropped.

`EngineConfig.allowUnverifiedAssets: true` turns the first two off. It is a
development escape hatch; do not ship it.

## Usage

### Basic — one engine, one file

```ts
import { PdfLatex } from '@typeward/texlive-wasm';

const pdflatex = new PdfLatex({
  enginePath: '/texlive-wasm/pdflatex/emscripten/pdflatex.wasm',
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

if (result.exitCode === 0) {
  const pdf = result.outputs.get('main.pdf')!;
  const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
  window.open(url);
} else {
  console.error(result.log);
}
```

### Multi-pass — bibtex + makeindex + rerun

`latexmk` drives several engines (the TeX engine plus bibtexu / biber /
makeindex / xdvipdfmx as the document needs them), and each is its own wasm
artifact — so it needs `engineConfig` to know where they live:

```ts
import { latexmk } from '@typeward/texlive-wasm';

const out = await latexmk({
  engine: 'pdflatex',
  mainTex: 'paper.tex',
  files: [
    { path: 'paper.tex', content: source },
    { path: 'refs.bib', content: bibtex },
  ],
  bibtex: true,
  makeindex: true,
  // One config for every engine latexmk builds; pass a function to vary it.
  engineConfig: (id) => ({
    enginePath: `/texlive-wasm/${id}/emscripten/${id}.wasm`,
    bundleUrl: `/texlive-wasm/texmf-core-${id}.tar.gz`,
  }),
  // Optional: a deadline for the whole pipeline, passes and helpers included.
  timeoutMs: 120_000,
});
```

Apps that keep engines alive across compiles should hand latexmk the handles
instead — see `createEngineManager` in the API surface below.

Keep `out.state` and pass it as `previous` with the next compile of the same
project. The references and the bibliography are known then, and an edit that does
not change them takes one pass instead of three.

### Fast recompiles

pdfLaTeX remembers states of a compile while its handle lives. The next run goes on
from the last state that an edit did not touch, and its result is the same as that
of a run from the start. This needs no call of its own: keep the handle, and call
`run()` in the same way again.

```ts
const r = await engine.run({
  args: ['-interaction=nonstopmode', '-synctex=1', 'book.tex'],
  files,
  // The pages that are done, long before the whole document is.
  previewPage: pageOnScreen,
  onPreview: ({ pdf, pages }) => show(pdf, pages),
  onProgress: ({ output, pages }) => {
    log += output;
    done = pages;
  },
  signal: controller.signal,
});
r.reused; // 0 to 1: the share of the work that was taken over
```

One pass over a book of 275 pages with 58 TikZ pictures and 174 numbered equations,
on a mid-range Android tablet and on a desktop:

|                                     | Tablet | Desktop |
| ----------------------------------- | ------ | ------- |
| every page from the start           | 32 s   | 10 s    |
| edit in the middle: the edited page | 1.9 s  | 0.2 s   |
| edit in the middle: the whole book  | 18 s   | 5.8 s   |
| edit near the end: the whole book   | 6 s    | 1 s     |

- `EngineConfig.restorePoints` sets the memory for it (default 160 MB), or turns
  it off.
- `signal` stops a run between two commands of TeX, and the handle stays usable: the
  next run goes on where that one stopped. `isReady()` tells whether it did.
- `maxOutputBytes` stops a macro that prints without end before it fills the memory.
- `engine.addFiles()` adds packages to the tree of a running engine.
- A preview is a complete PDF of the first pages. What LaTeX writes at the very end
  is missing in it, such as the transparency of TikZ.
- XeLaTeX and LuaLaTeX always start with the first page.

### Languages, packages and fonts

All bundles are made of TeX Live 2023: the LaTeX packages of Ubuntu 24.04
(`scripts/fetch-tds.sh`), and what these lack from the frozen archives of TeX Live
(`scripts/add-packages.mjs`). `scripts/data/texlive-packages.json` lists the latter
with a digest and the licence of each: hyphenation patterns, languages, the classes
of publishers, fonts.

- To add a package, write its name into that file with the value `null`, and run
  `npm run tds:pin`.
- Files under a GNU licence are not added, except for the Czech and Slovak
  hyphenation patterns. Languages whose patterns have no other licence, such as
  Hungarian, therefore do not break words.
- Fonts that exist only as Metafont sources (bbm, for example) do not work, because
  nothing here can draw them. Latin Modern stands in for the T1 fonts of cm-super.
- Cyrillic and Vietnamese come from CM Unicode, Greek from the CB fonts, all of them
  at one design size.

### Lower level — direct argv

```ts
import { createEngine } from '@typeward/texlive-wasm';

const engine = await createEngine('xelatex', {
  enginePath: '/texlive-wasm/xelatex/emscripten/xelatex.wasm',
  cdnBaseUrl: 'https://cdn.jsdelivr.net/npm/texlive-wasm-tlod@2026/dist/',
});

const r = await engine.run({
  args: ['-interaction=nonstopmode', '-halt-on-error', 'doc.tex'],
  files: [{ path: 'doc.tex', content }],
});
await engine.dispose();
```

## Tauri

`texlive-wasm/tauri` adds a `TauriFS` VFS backend that reads bundled
TeX Live resources directly from disk (no OPFS copy, no per-file fetch
overhead):

```ts
import { createEngine } from '@typeward/texlive-wasm';
import { withTauriFs, isTauri } from '@typeward/texlive-wasm/tauri';
import { BaseDirectory } from '@tauri-apps/plugin-fs';

const engine = await withTauriFs(
  (vfs) =>
    createEngine('xelatex', {
      vfs,
      enginePath: '/texlive-wasm/xelatex/emscripten/xelatex.wasm',
    }),
  { texmfRoot: 'texlive-wasm/texmf', baseDir: BaseDirectory.Resource },
);
```

A working SolidJS + Tauri 2.0 app is in [`examples/tauri/`](./examples/tauri/):

```bash
npm install
npm --prefix examples/tauri install
npm run tauri:dev
```

The example ships the engine + TDS as Tauri `resources`, so the resulting
installer is fully offline. See [`examples/tauri/README.md`](./examples/tauri/README.md).

## API surface

```ts
import {
  createEngine, // low-level: createEngine(id, config) → run({ args, files })
  PdfLatex,
  XeLatex,
  LuaLatex,
  Bibtexu,
  Makeindex,
  Xdvipdfmx,
  latexmk, // multi-pass driver
  createSynctex, // JS parser for .synctex(.gz) — file list today, lookups in Phase 4
  loadManifest, // tex-packages.json reader
} from '@typeward/texlive-wasm';

import { withTauriFs, createTauriFs, isTauri } from '@typeward/texlive-wasm/tauri';
```

VFS chain (consulted in order on every read):

1. **BundleFS** — preloaded core TDS in memory.
2. **TauriFS** / **OPFS** — when running under Tauri or a browser PWA.
3. **FETCHFS** — last-resort CDN long-tail fetch.

You can pass a custom chain via `EngineConfig.vfs` to override the
default for tests or unusual deployments.

## Releasing

```bash
# 1. Build the engines (Docker required).
npm run engines:build

# 2. Collect the TeX tree and build the formats with those engines.
bash scripts/fetch-tds.sh       # Docker again
npm run tds:add
node scripts/build-fmt.mjs && node scripts/build-xelatex-fmt.mjs && node scripts/build-lualatex-fmt.mjs
node scripts/smoke-all.mjs
npm run tds:pack

# 3. Pack release tarballs from engine-artifacts/.
npm run release:pack            # → release/*.tar.gz + checksums.json

# 4. Tag and push; .github/workflows/release.yml uploads the archives.
git tag v0.1.0-alpha.1
git push --tags
```

The release workflow is matrix-built per engine, packs via
`scripts/pack-release.mjs`, and attaches everything to the GitHub
Release. The `texlive-wasm` CLI then fetches from
`releases/download/<tag>/<asset>`.

Once the release assets are up, the workflow publishes the wrapper to npm
via [trusted publishing](https://docs.npmjs.com/trusted-publishers)
(OIDC — no token secret). A guard step fails the publish if
`package.json` doesn't match the tag, and prereleases land on the `next`
dist-tag per the [version contract](#version-contract).

## Layout

```
src/                  — TypeScript wrapper library (MIT)
  core/               — engine handles, manifest, worker bridge
  engines/            — typed wrappers for each engine
  vfs/                — BundleFS, OPFS, FETCHFS, TauriFS backends
  latexmk/            — multi-pass driver
  synctex/            — JS parser
  tauri.ts            — Tauri entry point
scripts/
  cli.cjs             — `npx @typeward/texlive-wasm`
  add-packages.mjs    — languages, packages and fonts for the TeX tree
  pack-release.mjs    — bundle engine-artifacts/ into release/*.tar.gz
  ensure-assets.mjs   — used by examples
demo/                 — Vite + SolidJS showcase site (deployed to GitHub Pages)
examples/tauri/       — Tauri 2.0 + SolidJS example
engine/               — Docker-based engine build (Emscripten + wasi-sdk)
plan.md               — design notes & roadmap
```

## License

MIT for the wrapper code in `src/` and the CLI. Engine artifacts inherit
their upstream TeX Live licenses (LPPL, GPL, and friends) — see the
TeX Live LICENSE.TL bundled with each release.
