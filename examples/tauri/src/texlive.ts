/**
 * Local glue around `texlive-wasm` for this Tauri example.
 *
 * The engine and its core bundle are fetched from texlive-wasm/ (staged into
 * public/ by scripts/ensure-assets.mjs), in the web build and in the app.
 *
 * In the app a TauriFS backend reads what the core bundle lacks straight off
 * disk, through @tauri-apps/plugin-fs.
 */

import { createEngine, PdfLatex as _PdfLatex } from '@typeward/texlive-wasm';
import { withTauriFs, isTauri } from '@typeward/texlive-wasm/tauri';
import type { EngineConfig, EngineHandle, VfsBackend } from '@typeward/texlive-wasm';
import type { PdfLatexCompileOptions, RunResult } from '@typeward/texlive-wasm';

// BaseDirectory.Resource in Tauri 2 (@tauri-apps/api/path). Kept as a
// number so the web build doesn't import the Tauri API.
const TAURI_RESOURCE = 11;

class TauriAwarePdfLatex extends _PdfLatex {
  /** Resolves once the TauriFS-backed handle is attached (Tauri only). */
  private tauriInit: Promise<void> | null = null;

  constructor(config: EngineConfig & { texmfRoot?: string } = {}) {
    const { texmfRoot, ...cfg } = config;
    super(cfg);
    if (isTauri()) {
      // The TDS is bundled under $RESOURCE/texlive-wasm/texmf (see
      // tauri.conf.json bundle.resources).
      this.tauriInit = this.initTauriHandle(cfg, texmfRoot ?? 'texlive-wasm/texmf');
    }
  }

  override async compile(options: PdfLatexCompileOptions): Promise<RunResult> {
    // Wait for the TauriFS handle before the base class lazily creates a
    // plain one — otherwise the first compile races the backend setup.
    if (this.tauriInit) await this.tauriInit;
    return super.compile(options);
  }

  private async initTauriHandle(cfg: EngineConfig, texmfRoot: string): Promise<void> {
    const handle: EngineHandle = await withTauriFs(
      (vfs: VfsBackend[]) => createEngine('pdflatex', { ...cfg, vfs }),
      { texmfRoot, baseDir: TAURI_RESOURCE },
    );
    this.handle = handle;
  }
}

export const PdfLatex = TauriAwarePdfLatex;
// Type alias so `let engine: PdfLatex` works — the export above is a value.
export type PdfLatex = TauriAwarePdfLatex;
export { isTauri };
export type { RunResult } from '@typeward/texlive-wasm';
