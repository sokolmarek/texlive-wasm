/**
 * An engine with restore points in a few lines: it copies the letters of
 * main.tex to main.pdf, one command per letter, and keeps everything it knows in
 * its memory, as the real one does. `\` reads other.tex, `!` ends with exit code 1,
 * `*` prints without end. A page has ten letters.
 */
import type { SessionModule } from '../src/core/session';

const PAGE = 4096;
const PAGES = 64;
const HASHES = PAGE;
const UNUSED = 3 * PAGE;
const STRINGS = 4 * PAGE;
/** Position in the text, length of the output, sum of all letters. */
const STATE = 8 * PAGE;
const BUFFER = 9 * PAGE;

export class Exit {
  constructor(readonly status: number) {}
}

export interface RestoreEngine extends SessionModule {
  /** Commands done in all runs together. */
  commands: number;
  starts: number;
  /** What happens at a command, to test a cancel at a known place. */
  onCommand?: ((position: number) => void) | undefined;
}

interface Handler {
  allocFile(f: number): void;
  getSize(f: number): number;
  setSize(f: number, size: number): number;
  read(f: number, to: number, n: number, at: number): number;
  write(f: number, from: number, n: number, at: number): number;
}

export function createRestoreEngine(print: (line: string) => void = () => {}): RestoreEngine {
  const HEAPU8 = new Uint8Array(PAGES * PAGE);
  const words = new Int32Array(HEAPU8.buffer);
  const dirs = new Set(['/']);
  const nodes = new Map<string, number>();
  let nextNode = 1;
  let cwd = '/';
  const files = () => engine.texliveLazyBackend as Handler;
  const path = (at: number) => {
    const end = HEAPU8.indexOf(0, at);
    return new TextDecoder().decode(HEAPU8.slice(at, end));
  };
  const node = (name: string) => nodes.get(`${cwd}/${name}`);
  const letter = (name: string, at: number): string => {
    const file = node(name);
    if (file === undefined) return '';
    return files().read(file, BUFFER, 1, at) ? String.fromCharCode(HEAPU8[BUFFER]!) : '';
  };
  const put = (text: string) => {
    let file = node('main.pdf');
    if (file === undefined) {
      nodes.set(`${cwd}/main.pdf`, (file = nextNode++));
      files().allocFile(file);
    }
    HEAPU8.set(new TextEncoder().encode(text), BUFFER);
    files().write(file, BUFFER, text.length, words[STATE / 4 + 1]!);
    words[STATE / 4 + 1]! += text.length;
  };

  const go = (): number => {
    for (;;) {
      engine.texliveCheckpoint?.(0);
      const position = words[STATE / 4]!;
      engine.onCommand?.(position);
      engine.commands++;
      const c = letter('main.tex', position);
      words[STATE / 4] = position + 1;
      if (c === '') break;
      if (c === '!') throw new Exit(1);
      if (c === '*') for (;;) put('*');
      put(c === '\\' ? letter('other.tex', 0) : c);
      words[STATE / 4 + 2] = (words[STATE / 4 + 2]! * 31 + c.charCodeAt(0)) | 0;
    }
    put(`[${words[STATE / 4 + 2]}]`);
    print(`done ${words[STATE / 4]}`);
    return 0;
  };

  const engine: RestoreEngine = {
    HEAPU8,
    commands: 0,
    starts: 0,
    FS: {
      mkdir: (p) => void dirs.add(p),
      chdir: (p) => void (cwd = p),
      readdir: (p) => {
        const folder = p.endsWith('/') ? p : `${p}/`;
        const inside = [...nodes.keys(), ...dirs].filter((n) => n !== p && n.startsWith(folder));
        return ['.', '..', ...new Set(inside.map((n) => n.slice(folder.length).split('/')[0]!))];
      },
      stat: (p) => ({ mode: dirs.has(p) ? 0x4000 : 0x8000, ino: nodes.get(p) ?? 0 }),
      ...{ writeFile: (p: string) => void nodes.set(p, 0) },
    },
    callMain: () => {
      engine.starts++;
      return go();
    },
    stringToUTF8: (text, to) => {
      HEAPU8.set(new TextEncoder().encode(`${text}\0`), to);
    },
    stackSave: () => 0,
    stackRestore: () => {},
    _malloc: () => STRINGS,
    _free: () => {},
    _texlive_mount_lazy: () => (dirs.add('/texmf-dist'), 0),
    _texlive_mount: (at) => (dirs.add(path(at)), 0),
    _texlive_touch: (at) => {
      nodes.set(path(at), nextNode);
      files().allocFile(nextNode++);
      return 0;
    },
    _texlive_resume: () => {
      go();
    },
    _texlive_finish: () => put('<early end>'),
    _texlive_pages: () => Math.floor(words[STATE / 4 + 1]! / 10),
    _texlive_hash_buffer: () => HASHES,
    _texlive_hash_pages: (start, count) => {
      for (let i = 0; i < count; i++) {
        let a = 0;
        let b = 0;
        // The results are written into the memory too, so that page has to look the same.
        const from = start / 4 + (i * PAGE) / 4;
        const own = from * 4 >= HASHES && from * 4 < UNUSED;
        for (let k = 0; !own && k < PAGE / 4; k++) {
          a = (Math.imul(a ^ words[from + k]!, 0x9e3779b1) + (words[from + k]! ? 1 : 0)) | 0;
          b = (Math.imul(b, 31) + words[from + k]!) | 0;
        }
        words[HASHES / 4 + 2 * i] = a;
        words[HASHES / 4 + 2 * i + 1] = b;
      }
    },
    _texlive_unused: () => {
      words.set([40 * PAGE, 50 * PAGE, 0, 0, 60 * PAGE, 0x7ffff000], UNUSED / 4);
      return UNUSED;
    },
  };
  return engine;
}
