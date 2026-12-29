# Patches to TeX Live

Changes to the upstream `texlive-source` tag that cannot be made from outside.
The `source` target of `engine/Makefile` applies them, on every build.

- `01-pdftex-restore-points.patch`: restore points in pdfTeX. A change file,
  `pdftexdir/restore-points.ch`, lets the host take a copy of the running engine
  between two commands, go on from such a copy (`texlive_go_on`) and close the PDF
  file early (`texlive_finish`). `scripts/restore-points.c` has the C half,
  `src/core/session.ts` the host.

pdfTeX is under the GPL, version 2 or later, and this patch changes it. So the source
of the published `pdflatex.wasm` is TeX Live at the commit of
`vendor/texlive-source` together with this folder and the rest of `engine/`, all at
the tag of the release. Whoever passes the binary on has to give that source too, or a
written offer of it (section 3 of the licence).

Two more changes are made by scripts, because they are a matter of the build and
not of the source: `scripts/patch-icu-makefile.sh` (how the ICU data is packed) and
the copy of `mh-linux` over `mh-unknown` for the host triple of Emscripten.

## Convention

- One patch per concern, named `NN-short-description.patch`. NN is the order.
- Made with `git diff` in the source tree, so that `git apply` takes it back too.
- A change to one of the `.web` programs goes into a change file of its own, which
  the patch adds and lists in the Makefile. That survives a new TeX Live better
  than a change to the program.
