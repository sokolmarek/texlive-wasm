# demo/: the showcase site

SolidJS + Vite app deployed to **https://sokolmarek.github.io/texlive-wasm/**.
It uses the npm API of `@typeward/texlive-wasm` and nothing else: every compile
goes through `latexmk()` / `createEngine()` with one Web Worker per engine
(see `src/engine-manager.ts`).

The tabs: a live pdflatex editor, the XeLaTeX →
xdvipdfmx two-worker pipeline, LuaLaTeX with `\directlua`, bibliography via
BibTeXu, makeindex, multi-pass rerun, SyncTeX parsing, a sample gallery, and
an architecture page.

## Runtime assets

The app fetches everything from `core/` next to `index.html`:

```
core/
├── <engine>/emscripten/<engine>.{js,wasm}   # per engine, lazy
├── biber/emscripten/biber-vfs.tar.gz        # Perl and biber itself
├── texmf.tar.gz                             # TeX tree with the rebuilt .fmt files, over 100 MB
└── icudt78l.dat                             # ICU data (xelatex + bibtexu only, 22 MB)
```

- **Dev / preview:** the vite middleware serves the repo-root
  `engine-artifacts/` at `/core/*`. Fill it once, from the repo root. A release
  has all of it, the formats included:

  ```bash
  node scripts/cli.cjs download-assets ./engine-artifacts
  ```

  With engines of your own (`npm run engines:build`), follow
  [A release](../docs/development.md#a-release) up to `npm run tds:pack`.

- **Production:** `.github/workflows/deploy-site.yml` takes the engines of a
  release, puts a TeX tree without the added fonts together, and copies the
  files into `dist/core/` after `vite build`.

## Run

```bash
npm run build            # repo root: the demo takes the library from file:..
cd demo
npm install
npm run dev              # → http://localhost:1420
```

## No cross-origin isolation needed

The engines are single-threaded wasm (since v0.2.0-alpha): no
SharedArrayBuffer, so no COOP/COEP headers and no service worker.
Plain static hosting works, and dev/preview/production behave identically.

## Previewing the production build locally

```bash
npm run build
# stage assets exactly like the deploy workflow does:
for e in pdflatex xelatex lualatex bibtexu xdvipdfmx makeindex biber; do
  mkdir -p dist/core/$e/emscripten
  cp ../engine-artifacts/$e/emscripten/$e.{js,wasm} dist/core/$e/emscripten/
done
cp ../engine-artifacts/biber/emscripten/biber-vfs.tar.gz dist/core/biber/emscripten/
cp ../engine-artifacts/texmf.tar.gz ../engine-artifacts/icudt78l.dat dist/core/
npm run preview
npx serve dist           # plain static hosting works, without special headers
```
