import { describe, expect, it, vi } from 'vitest';
import { canResume, Session, type SessionOptions } from '../src/core/session';
import { createRestoreEngine, type RestoreEngine } from './restore-engine';

const enc = (s: string) => new TextEncoder().encode(s);
const files = (main: string, more: Record<string, string> = {}) =>
  new Map(Object.entries({ 'main.tex': main, ...more }).map(([p, s]) => [p, enc(s)]));

/** A restore point at every command, unless told otherwise. */
function start(options: SessionOptions = {}): { engine: RestoreEngine; session: Session } {
  const engine: RestoreEngine = createRestoreEngine((line) => void (session.stdout += `${line}\n`));
  const session = new Session(engine, { gapMs: 0, ...options });
  // Every look at the clock counts here.
  const real = engine.texliveCheckpoint!;
  engine.texliveCheckpoint = (stack) => {
    (session as unknown as { nextAt: number }).nextAt = 0;
    return real(stack);
  };
  session.mount([['tex/a.sty', enc('style')]]);
  return { engine, session };
}

const pdf = async (session: Session, input: Map<string, Uint8Array>) => {
  const { outputs, exitCode, stdout, reused } = await session.run({
    args: ['main.tex'],
    files: input,
  });
  return { pdf: new TextDecoder().decode(outputs.get('main.pdf')), exitCode, stdout, reused };
};

describe('a session', () => {
  it('gives what a run from the start gives, and does less for it', async () => {
    const text = 'a long text about nothing at all, in one line';
    const { engine, session } = start();
    await pdf(session, files(text));
    const all = engine.commands;
    const edited = text.replace('one', 'two');
    engine.commands = 0;
    const resumed = await pdf(session, files(edited));
    expect(engine.commands).toBeLessThan(all / 2);
    expect(engine.starts).toBe(1);
    expect(resumed.reused).toBeGreaterThan(0);
    const fresh = await pdf(start({ maxBytes: 0 }).session, files(edited));
    expect({ ...resumed, reused: 0 }).toEqual(fresh);
  });

  it('starts over for other arguments or another file, but not for an edit', async () => {
    const { engine, session } = start();
    await pdf(session, files('some text'));
    // Before the first command nothing of the document was read.
    expect((await pdf(session, files('Some text'))).pdf).toMatch(/^Some text\[/);
    expect(engine.starts).toBe(1);
    await pdf(session, files('Some text', { 'new.tex': '' }));
    expect(engine.starts).toBe(2);
    await session.run({
      args: ['-draftmode', 'main.tex'],
      files: files('Some text', { 'new.tex': '' }),
    });
    expect(engine.starts).toBe(3);
  });

  it('starts over on the next day, because TeX asked for the date', async () => {
    const { engine, session } = start();
    await pdf(session, files('some text'));
    const real = Date.prototype.toDateString;
    Date.prototype.toDateString = () => 'another day';
    try {
      await pdf(session, files('some text'));
    } finally {
      Date.prototype.toDateString = real;
    }
    expect(engine.starts).toBe(2);
  });

  it('sees an edit in a file that was read in the middle', async () => {
    const { session, engine } = start();
    const main = 'before \\ and after';
    await pdf(session, files(main, { 'other.tex': 'x', 'unread.tex': '1' }));
    const second = await pdf(session, files(main, { 'other.tex': 'y', 'unread.tex': '1' }));
    expect(second.pdf).toContain('before y and after');
    engine.commands = 0;
    await pdf(session, files(main, { 'other.tex': 'y', 'unread.tex': '2' }));
    // Nothing that was read is different: only the last step is done again.
    expect(engine.commands).toBeLessThan(3);
  });

  describe('the place of an edit', () => {
    const main = `${'a'.repeat(100)}\\${'b'.repeat(100)}`;
    const other = (edit: string) => ({ 'other.tex': `short file ${edit} with an edit` });
    /** Points only at the first command and before the places. */
    const sparse = () => {
      const engine = createRestoreEngine(undefined, 16);
      const session = new Session(engine, { gapMs: 1e9 });
      session.mount([]);
      const commands = async (input: Map<string, Uint8Array>) => {
        engine.commands = 0;
        const { pdf: got } = await pdf(session, input);
        const whole = await pdf(start({ maxBytes: 0 }).session, input);
        expect(got).toBe(whole.pdf);
        return engine.commands;
      };
      return commands;
    };

    it('is where the next run goes on, also at the beginning of a file', async () => {
      const commands = sparse();
      await commands(files(main, other('')));
      expect(await commands(files(main, other('1')))).toBeGreaterThan(200);
      expect(await commands(files(main, other('12')))).toBeLessThan(130);
      expect(await commands(files(main, other('')))).toBeLessThan(130);
    });

    it('is still known after an edit somewhere else', async () => {
      const commands = sparse();
      await commands(files(main, other('')));
      await commands(files(main, other('1')));
      expect(await commands(files(`c${main}`, other('1')))).toBeGreaterThan(200);
      expect(await commands(files(`c${main}`, other('12')))).toBeLessThan(130);
    });
  });

  it('tells how many pages are done whenever it pauses', async () => {
    const { session } = start();
    const real = performance.now.bind(performance);
    // Every look at the clock is ten milliseconds later.
    let looks = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + 10 * looks++);
    const seen: (number | undefined)[] = [];
    try {
      await session.run({
        args: ['main.tex'],
        files: files('x'.repeat(200)),
        onPause: (pages) => void seen.push(pages),
      });
    } finally {
      clock.mockRestore();
    }
    expect(seen.length).toBeGreaterThan(2);
    expect(seen).toEqual([...seen].sort((a, b) => a! - b!));
    expect(seen.at(-1)).toBeGreaterThan(5);
  });

  it('can be cancelled, and goes on where it stopped', async () => {
    const { engine, session } = start();
    const text = 'word '.repeat(40);
    engine.onCommand = (position) => {
      if (position < 100) return;
      engine.onCommand = undefined;
      session.cancel();
      const until = performance.now() + 120;
      while (performance.now() < until);
    };
    await expect(pdf(session, files(text))).rejects.toMatchObject({ name: 'EngineCancelledError' });
    engine.commands = 0;
    const after = await pdf(session, files(text));
    expect(engine.commands).toBeLessThanOrEqual(text.length - 100 + 1);
    expect(after).toMatchObject({ exitCode: 0, stdout: `done ${text.length + 1}\n` });
    expect(after.pdf).toBe((await pdf(start().session, files(text))).pdf);
  });

  it('keeps the exit code of a document with errors, and can be used after it', async () => {
    const { session } = start();
    expect((await pdf(session, files('bad!'))).exitCode).toBe(1);
    expect((await pdf(session, files('bad?'))).pdf).toMatch(/^bad\?\[/);
  });

  it('stops an engine that prints without end, and can be used after it', async () => {
    const { session } = start();
    await expect(
      session.run({ args: ['main.tex'], files: files('some*'), maxOutput: 1000 }),
    ).rejects.toMatchObject({ name: 'EngineOutputLimitError' });
    expect((await pdf(session, files('some'))).pdf).toMatch(/^some\[/);
  });

  it.each([
    ['a document', 'some text', 0],
    ['one with an error', 'some text!', 1],
  ])(
    'hands back the results of %s in any case, and an .aux file only if it is new',
    async (...c) => {
      const [, text, exit] = c;
      const engine = createRestoreEngine(undefined, 1, {
        'main.aux': 'labels',
        'main.log': 'all is well',
        'main.synctex.gz': 'places',
      });
      const session = new Session(engine, { gapMs: 0 });
      session.mount([]);
      // An app that keeps the whole folder, with the results in it.
      let folder: ReadonlyMap<string, Uint8Array> = files(text, { 'plot.pdf': 'a figure' });
      const results = ['main.log', 'main.pdf', 'main.synctex.gz'];
      for (const expected of [['main.aux', ...results], results, results]) {
        const { outputs, exitCode } = await session.run({ args: ['main.tex'], files: folder });
        expect(exitCode).toBe(exit);
        expect([...outputs.keys()].sort()).toEqual(expected);
        folder = new Map([...folder, ...outputs]);
      }
    },
  );

  it('stays within the memory it may use', async () => {
    const limit = 40 * 4096;
    const { session } = start({ maxBytes: limit });
    const text = 'word '.repeat(300);
    await pdf(session, files(text));
    // One more copy fits before the next look at the size.
    expect(session.size).toBeLessThan(limit + 16 * 4096);
    const edited = `${text.slice(0, -20)}other${text.slice(-20)}`;
    expect((await pdf(session, files(edited))).pdf).toBe(
      (await pdf(start({ maxBytes: 0 }).session, files(edited))).pdf,
    );
  });

  it('keeps nothing of a run when restore points are off, however it ended', async () => {
    const { engine, session } = start({ maxBytes: 0, previewMs: -Infinity });
    const text = 'word '.repeat(40);
    await pdf(session, files(text));
    const { size } = session;
    let previews = 0;
    for (const word of ['one', 'two', 'three']) {
      const edited = files(`${text}${word} ${text}`);
      await session.run({
        args: ['main.tex'],
        files: edited,
        preview: { show: () => void previews++ },
      });
      expect(session.size).toBe(size);
      engine.onCommand = (position) => {
        if (position < 100) return;
        engine.onCommand = undefined;
        session.cancel();
        const until = performance.now() + 120;
        while (performance.now() < until);
      };
      await expect(pdf(session, edited)).rejects.toMatchObject({ name: 'EngineCancelledError' });
      expect(session.size).toBe(size);
      expect((await pdf(session, edited)).reused).toBe(0);
    }
    expect(previews).toBe(3);
  });

  describe('previews', () => {
    const text = 'A document of some length, in which only one word is different. '.repeat(3);
    const edited = `${text.slice(0, 95)}changed${text.slice(95)}`;
    const previews = async (options: SessionOptions, page?: number, spoil?: () => void) => {
      const { engine, session } = start({ previewMs: -Infinity, ...options });
      await pdf(session, files(text));
      if (spoil) engine._texlive_finish = spoil;
      const seen: { text: string; pages: number; at: number }[] = [];
      let position = 0;
      engine.onCommand = (p) => (position = p);
      const result = await session.run({
        args: ['main.tex'],
        files: files(edited),
        preview: {
          show: ({ pdf: bytes, pages }) =>
            seen.push({ text: new TextDecoder().decode(bytes), pages, at: position }),
          ...(page !== undefined ? { page } : {}),
        },
      });
      const whole = await pdf(start().session, files(edited));
      expect(new TextDecoder().decode(result.outputs.get('main.pdf'))).toBe(whole.pdf);
      expect(result.stdout).toBe(whole.stdout);
      return seen;
    };

    it('shows the page with the edit once, long before the end', async () => {
      const seen = await previews({});
      expect(seen).toHaveLength(1);
      expect(seen[0]!.text).toMatch(/^A document.*changed.*<early end>$/);
      expect(seen[0]!.pages).toBeGreaterThan(edited.indexOf('changed') / 10);
      expect(seen[0]!.at).toBeLessThan(130);
    });

    it('waits for the page that somebody looks at', async () => {
      const [only] = await previews({}, 16);
      expect(only!.pages).toBe(17);
    });

    it('does without when the whole document is about as fast', async () => {
      expect(await previews({ previewMs: 60_000 })).toEqual([]);
    });

    it('does no harm when the early end fails', async () => {
      const fail = () => {
        throw new Error('no such font');
      };
      expect(await previews({}, 1, fail)).toEqual([]);
    });
  });

  it('recognizes an engine that was built without restore points', () => {
    const engine: object = createRestoreEngine();
    expect(canResume(engine)).toBe(true);
    expect(canResume({ ...engine, _texlive_resume: undefined })).toBe(false);
  });
});
