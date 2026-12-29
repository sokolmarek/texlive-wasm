# Working on texlive-wasm

## Layout

```
src/                  TypeScript wrapper library (MIT)
  core/               engine handles, manifest, worker bridge
  engines/            typed wrappers for each engine
  vfs/                BundleFS, OPFS, FetchFS, TauriFS backends
  latexmk/            passes and tools
  synctex/            parser
  tauri.ts            Tauri entry point
scripts/
  cli.cjs             `npx @typeward/texlive-wasm`
  add-packages.mjs    languages, packages and fonts for the TeX tree
  pack-release.mjs    engine-artifacts/ into release/*.tar.gz
  ensure-assets.mjs   used by the example
demo/                 the demo site (Vite + SolidJS, on GitHub Pages)
examples/tauri/       example app (Tauri 2 + SolidJS)
engine/               engine build in Docker (Emscripten + wasi-sdk)
plan.md               design notes and roadmap
```

## The TeX tree

`scripts/fetch-tds.sh` takes the LaTeX packages of Ubuntu 24.04, and `scripts/add-packages.mjs`
adds what these lack from the frozen archives of TeX Live 2023. `scripts/data/texlive-packages.json`
lists the added ones, each with a digest and its licence in the catalogue of TeX Live.

To add a package, write its name into that file with the value `null`, and run `npm run tds:pin`.

## A release

```bash
# 1. Build the engines (Docker required).
npm run engines:build

# 2. Collect the TeX tree and build the formats with those engines.
bash scripts/fetch-tds.sh       # Docker again
npm run tds:add
node scripts/build-fmt.mjs && node scripts/build-xelatex-fmt.mjs && node scripts/build-lualatex-fmt.mjs
node scripts/smoke-all.mjs
npm run tds:pack -- --no-brotli # texmf.tar.gz, and then the smaller bundles
for engine in pdflatex xelatex lualatex; do
  npm run tds:pack -- --tier core --engine "$engine" --no-brotli
done
npm run tds:pack -- --tier full --engine pdflatex --no-brotli
npm run tds:pack -- --tier languages --engine pdflatex --no-brotli

# 3. Pack release tarballs from engine-artifacts/.
npm run release:pack            # makes release/*.tar.gz and checksums.json

# 4. Tag and push. The workflow does steps 1 to 3 again and publishes the result.
git tag "v$(node -p "require('./package.json').version")"
git push --tags
```

`.github/workflows/release.yml` builds each engine, compiles documents with all of them, and
attaches the archives to the GitHub Release, where `download-assets` finds them. Then it publishes
the wrapper to npm by [trusted publishing](https://docs.npmjs.com/trusted-publishers), without a
token, as `latest` or `next` ([Versions](../README.md#versions) has the rule). It stops when the tag
and `package.json` differ.

## WASI

`make -C engine pdflatex-wasi` builds pdfLaTeX for WASI (`pdflatex.wasm`, 2.0 MB, with wasi-sdk). It is
an experiment: nothing in the wrapper runs it, and it is not published.

## A manifest for a CDN

`manifestUrl` and `cdnBaseUrl` need a `tex-packages.json`, which a release does not have. Make it
from the unpacked tree that the CDN serves:

```bash
npm run manifest:build -- --tds public/texlive-wasm/texmf --out tex-packages.json
```

With `--core-bundle-url` and `--core-bundle-file` it also names a core bundle and its digest.
