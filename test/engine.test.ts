/**
 * createEngine() against a stand-in for the worker, on the other end of a real
 * message channel: what crosses it is cloned and transferred as in a browser.
 */
import * as Comlink from 'comlink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine } from '../src/core/engine';
import type { Progress, RunOptions, RunResult, VfsBackend } from '../src/core/types';
import type { BackendHost, WorkerApi } from '../src/core/worker';

const RESULT: RunResult = {
  exitCode: 0,
  stdout: '',
  stderr: '',
  outputs: new Map(),
  log: '',
  durationMs: 1,
};

let api: Partial<WorkerApi>;
let workers: { terminated: boolean }[] = [];

class FakeWorker {
  terminated = false;
  private readonly ports = new MessageChannel();
  postMessage = this.ports.port1.postMessage.bind(this.ports.port1);
  addEventListener = this.ports.port1.addEventListener.bind(this.ports.port1);
  removeEventListener = this.ports.port1.removeEventListener.bind(this.ports.port1);
  constructor() {
    this.ports.port1.start();
    Comlink.expose(api, this.ports.port2 as unknown as Comlink.Endpoint);
    workers.push(this);
  }
  terminate() {
    this.terminated = true;
    this.ports.port1.close();
  }
}

beforeEach(() => {
  workers = [];
  api = { init: async () => {}, run: async () => RESULT, dispose: async () => {} };
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

/** Four bytes somewhere in a large archive. */
const inside = () => new Uint8Array(100_000).subarray(500, 504);
const weight = (bytes: unknown) => (bytes as Uint8Array).buffer.byteLength;
const config = { useWorker: true, vfs: [] as VfsBackend[] };

describe('createEngine', () => {
  it('sends the bytes of a file, not of the archive around it', async () => {
    const seen: number[] = [];
    api.init = async (_options, host) => {
      seen.push(weight(await (host as unknown as BackendHost).read(0, 'a.sty')));
    };
    api.run = async ({ files }: RunOptions) => {
      seen.push(weight(files![0]!.content));
      return RESULT;
    };
    api.addFiles = async (files) => void seen.push(weight(files[0]!.content));
    const vfs = [{ id: 'archive', read: inside }];
    const engine = await createEngine('pdflatex', { ...config, vfs });
    const files = [{ path: 'a.png', content: inside() }];
    await engine.run({ args: [], files });
    await engine.addFiles(files);
    expect(seen).toEqual([4, 4, 4]);
    // The caller goes on using them.
    expect(files[0]!.content.byteLength).toBe(4);
    await engine.dispose();
  });

  it('can be aborted while it loads', async () => {
    api.init = () => new Promise(() => {});
    const abort = new AbortController();
    const loading = createEngine('pdflatex', { ...config, signal: abort.signal });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    abort.abort();
    await expect(loading).rejects.toThrow(/loading was aborted/);
    expect(workers[0]!.terminated).toBe(true);
    await expect(createEngine('pdflatex', { ...config, signal: abort.signal })).rejects.toThrow(
      /loading was aborted/,
    );
    expect(workers).toHaveLength(1);
  });

  it('is not touched by the same signal once it is there', async () => {
    const abort = new AbortController();
    const engine = await createEngine('pdflatex', { ...config, signal: abort.signal });
    abort.abort();
    expect(await engine.run({ args: [] })).toEqual(RESULT);
    await engine.dispose();
  });

  it('reports progress until the result is there', async () => {
    let late = () => {};
    api.run = async (_options, _onPreview, onProgress) => {
      onProgress!({ output: 'This is TeX', pages: 3 });
      late = () => onProgress!({ output: 'too late' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return RESULT;
    };
    const seen: Progress[] = [];
    const engine = await createEngine('pdflatex', config);
    await engine.run({ args: [], onProgress: (p) => seen.push(p) });
    late();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toEqual([{ output: 'This is TeX', pages: 3 }]);
    await engine.dispose();
  });
});
