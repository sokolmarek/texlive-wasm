import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineHandle, EngineId, RunResult } from '../src/core/types';

const created: EngineId[] = [];
const disposed: EngineId[] = [];
let failFor: EngineId | null = null;
/** Set to hold a run open: the manager must not evict an engine mid-compile. */
let runGate: { promise: Promise<void>; release: () => void } | null = null;
/** Set for a run that can only be stopped with its worker. */
let stuck = false;

vi.mock('../src/core/engine', () => ({
  createEngine: async (id: EngineId): Promise<EngineHandle> => {
    if (failFor === id) throw new Error(`boom ${id}`);
    created.push(id);
    // Mirrors the real handle: disposing terminates the worker, and a
    // terminated worker reports itself not ready ever after (engine.ts).
    let ready = true;
    return {
      id,
      config: {},
      run: async (): Promise<RunResult> => {
        if (!ready) throw new Error(`Engine ${id} has been disposed`);
        if (runGate) await runGate.promise;
        if (stuck) {
          ready = false;
          throw new Error('run aborted; worker terminated');
        }
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          outputs: new Map(),
          log: '',
          durationMs: 1,
        };
      },
      addFiles: async () => {},
      dispose: async () => {
        ready = false;
        disposed.push(id);
      },
      isReady: () => ready,
    };
  },
}));

import { createEngineManager } from '../src/core/manager';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

beforeEach(() => {
  created.length = 0;
  disposed.length = 0;
  failFor = null;
  runGate = null;
  stuck = false;
});

const config = () => ({});

describe('createEngineManager', () => {
  it('memoizes handles per engine', async () => {
    const mgr = createEngineManager({ config });
    const a = await mgr.engine('pdflatex');
    const b = await mgr.engine('pdflatex');
    expect(a).toBe(b);
    expect(created).toEqual(['pdflatex']);
  });

  it('evicts the least-recently-used idle engine at the cap', async () => {
    const evicted: EngineId[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 2,
      onEvict: (id) => evicted.push(id),
    });
    await mgr.engine('pdflatex');
    await mgr.engine('bibtexu');
    await mgr.engine('pdflatex'); // bump pdflatex → bibtexu is now LRU
    await mgr.engine('makeindex'); // over cap → bibtexu evicted
    expect(evicted).toEqual(['bibtexu']);
    await vi.waitFor(() => expect(disposed).toContain('bibtexu'));
    expect(mgr.live().sort()).toEqual(['makeindex', 'pdflatex']);
  });

  it('never evicts engines pinned by withEngines', async () => {
    const evicted: EngineId[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 1,
      onEvict: (id) => evicted.push(id),
    });
    await mgr.withEngines(['pdflatex', 'bibtexu'], async (handles) => {
      expect(handles.size).toBe(2);
      // Cap is 1 but both are pinned — nothing may be evicted mid-pipeline.
      await mgr.engine('makeindex');
      expect(evicted).not.toContain('pdflatex');
      expect(evicted).not.toContain('bibtexu');
    });
    // After unpinning, new demand can evict them again.
    await mgr.engine('xdvipdfmx');
    expect(evicted.length).toBeGreaterThan(0);
  });

  it('a failed init does not poison the slot', async () => {
    const mgr = createEngineManager({ config });
    failFor = 'lualatex';
    await expect(mgr.engine('lualatex')).rejects.toThrow('boom');
    failFor = null;
    await expect(mgr.engine('lualatex')).resolves.toBeDefined();
  });

  it('dispose() without id tears everything down', async () => {
    const mgr = createEngineManager({ config });
    await mgr.engine('pdflatex');
    await mgr.engine('bibtexu');
    await mgr.dispose();
    expect(disposed.sort()).toEqual(['bibtexu', 'pdflatex']);
    expect(mgr.live()).toEqual([]);
  });

  it('never evicts an engine that is mid-run', async () => {
    const evicted: EngineId[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 1,
      onEvict: (id) => evicted.push(id),
    });
    runGate = gate();

    const pdflatex = await mgr.engine('pdflatex');
    const inFlight = pdflatex.run({ args: ['main.tex'] });
    // Demand another engine while the first is still inside callMain. Evicting
    // it here would terminate a worker mid-compile — the run's reply could
    // never arrive.
    await mgr.engine('bibtexu');
    expect(evicted).not.toContain('pdflatex');

    runGate.release();
    await expect(inFlight).resolves.toMatchObject({ exitCode: 0 });

    // Once the run is done the engine is idle again and may be evicted.
    await mgr.engine('makeindex');
    expect(evicted).toContain('pdflatex');
  });

  it('waits for the evicted engine to be gone before loading the next', async () => {
    const order: string[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 1,
      onEvict: (id) => order.push(`evict ${id}`),
      onLoad: (id) => order.push(`load ${id}`),
    });
    await mgr.engine('pdflatex');
    await mgr.engine('bibtexu');

    // The old worker's memory must be released before the new one allocates
    // its own tree — that peak is the whole point of the cap.
    expect(order).toEqual(['load pdflatex', 'evict pdflatex', 'load bibtexu']);
    expect(disposed).toEqual(['pdflatex']);
    expect(created).toEqual(['pdflatex', 'bibtexu']);
  });

  it('a handle evicted between two runs reloads instead of dying', async () => {
    const mgr = createEngineManager({ config, maxLiveEngines: 1 });
    const pdflatex = await mgr.engine('pdflatex');
    await pdflatex.run({ args: ['main.tex'] });

    // Another compile takes the only slot; pdflatex is idle, so it is evicted.
    await mgr.engine('bibtexu');
    await vi.waitFor(() => expect(disposed).toContain('pdflatex'));

    // The caller still holds its handle. Running it must reload the engine,
    // not hand back the worker that was terminated underneath it.
    await expect(pdflatex.run({ args: ['main.tex'] })).resolves.toMatchObject({ exitCode: 0 });
    expect(created).toEqual(['pdflatex', 'bibtexu', 'pdflatex']);
  });

  it('reports readiness for the engine the next run would use, not the evicted worker', async () => {
    const mgr = createEngineManager({ config, maxLiveEngines: 1 });
    const pdflatex = await mgr.engine('pdflatex');
    expect(pdflatex.isReady()).toBe(true);

    // Evicted between runs: the worker it was minted around is terminated.
    await mgr.engine('bibtexu');
    await vi.waitFor(() => expect(disposed).toContain('pdflatex'));
    expect(pdflatex.isReady()).toBe(false);

    // run() reloads it, so isReady() must agree that it is live again rather
    // than keep answering for the worker that is gone.
    await pdflatex.run({ args: ['main.tex'] });
    expect(pdflatex.isReady()).toBe(true);
  });

  it('makes a new engine for one whose worker was killed to stop a run', async () => {
    const loaded: EngineId[] = [];
    const evicted: EngineId[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 1,
      onLoad: (id) => loaded.push(id),
      onEvict: (id) => evicted.push(id),
    });
    const run = { args: ['main.tex'] };
    const xelatex = await mgr.engine('xelatex');
    const ways = [
      () => xelatex.run(run),
      async () => (await mgr.engine('xelatex')).run(run),
      () => mgr.withEngines(['xelatex'], (handles) => handles.get('xelatex')!.run(run)),
      // In one that is still going on, too.
      () =>
        mgr.withEngines(['xelatex'], async (handles) => {
          stuck = true;
          await expect(handles.get('xelatex')!.run(run)).rejects.toThrow('terminated');
          stuck = false;
          return handles.get('xelatex')!.run(run);
        }),
    ];
    for (const again of ways) {
      stuck = true;
      await expect(xelatex.run(run)).rejects.toThrow('terminated');
      stuck = false;
      expect(xelatex.isReady()).toBe(false);
      await expect(again()).resolves.toMatchObject({ exitCode: 0 });
      expect(xelatex.isReady()).toBe(true);
    }
    expect(loaded).toHaveLength(6);
    // There was nothing to make room for.
    expect(evicted).toEqual([]);
    expect(mgr.live()).toEqual(['xelatex']);
  });

  it('does not evict the engine a leased handle is about to run on', async () => {
    const evicted: EngineId[] = [];
    const mgr = createEngineManager({
      config,
      maxLiveEngines: 1,
      onEvict: (id) => evicted.push(id),
    });
    runGate = gate();

    const pdflatex = await mgr.engine('pdflatex');
    // run() pins synchronously, before it awaits the worker — so a compile
    // that starts in the same tick cannot take the slot out from under it.
    const inFlight = pdflatex.run({ args: ['main.tex'] });
    const other = mgr.engine('bibtexu');

    expect(evicted).not.toContain('pdflatex');
    runGate.release();
    await expect(inFlight).resolves.toMatchObject({ exitCode: 0 });
    await other;
  });

  it('disposing a leased handle retires the slot rather than leaving a dead one', async () => {
    const mgr = createEngineManager({ config });
    const first = await mgr.engine('pdflatex');
    await first.dispose();
    expect(disposed).toEqual(['pdflatex']);
    expect(mgr.live()).toEqual([]);

    // The next request must build a fresh worker, not hand back the dead one.
    const second = await mgr.engine('pdflatex');
    expect(second).not.toBe(first);
    expect(created).toEqual(['pdflatex', 'pdflatex']);
  });
});
