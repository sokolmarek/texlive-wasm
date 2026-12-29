import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withExtensions } from '../vite.config';

describe('the declaration files', () => {
  const written = (file: string, content: string) =>
    withExtensions(resolve(__dirname, '../dist', file), content);

  it('name the files they import in full, as Node does', () => {
    expect(written('index.d.ts', "export { createEngine } from './core/engine';")).toBe(
      "export { createEngine } from './core/engine.js';",
    );
    expect(written('index.d.ts', "export type { LatexmkState } from './latexmk';")).toBe(
      "export type { LatexmkState } from './latexmk/index.js';",
    );
    expect(written('vfs/index.d.ts', 'type A = import("../core/types").EngineId;')).toBe(
      'type A = import("../core/types.js").EngineId;',
    );
  });

  it('leave packages and full names alone', () => {
    const text = "import * as Comlink from 'comlink';\nimport { a } from './core/types.js';";
    expect(written('index.d.ts', text)).toBe(text);
  });
});
