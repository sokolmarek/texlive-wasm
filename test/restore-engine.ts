/**
 * An engine with restore points in a few lines: it copies the letters of
 * main.tex to main.pdf, one command per letter, and keeps everything it knows in
 * its memory, as the real one does. `\` includes other.tex, `!` ends with exit code 1,
 * `*` prints without end. A page has ten letters. The files in `more` are written when
 * it ends, like the log of the real one.
 */
import type { SessionModule } from '../src/core/session';

const PAGE = 4096;
const PAGES = 64;
const HASHES = PAGE;
const UNUSED = 3 * PAGE;
const STRINGS = 4 * PAGE;
/** Position in the text, length of the output, sum of all letters, position in
 *  other.tex plus one. Then from where to where each of the buffers goes. */
const STATE = 8 * PAGE;
const BUFFER = 9 * PAGE;
const BLOCKS = [10 * PAGE, 11 * PAGE];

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

/** `block` is how many letters it reads at once. */
export function createRestoreEngine(
  print: (line: string) => void = () => {},
  block = 1,
  more: string[] = [],
): RestoreEngine {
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
  const letter = (name: 'main.tex' | 'other.tex', at: number): string => {
    const file = node(name);
    if (file === undefined) return '';
    const which = name === 'main.tex' ? 0 : 1;
    const range = STATE / 4 + 4 + 2 * which;
    if (at < words[range]! || at >= words[range + 1]!) {
      words[range] = at;
      words[range + 1] = at + files().read(file, BLOCKS[which]!, block, at);
    }
    const found = at < words[range + 1]!;
    return found ? String.fromCharCode(HEAPU8[BLOCKS[which]! + at - words[range]!]!) : '';
  };
  const write = (name: string, text: string, at: number) => {
    let file = node(name);
    if (file === undefined) {
      nodes.set(`${cwd}/${name}`, (file = nextNode++));
      files().allocFile(file);
    }
    if (at === 0) files().setSize(file, 0);
    HEAPU8.set(new TextEncoder().encode(text), BUFFER);
    files().write(file, BUFFER, text.length, at);
  };
  const put = (text: string) => {
    write('main.pdf', text, words[STATE / 4 + 1]!);
    words[STATE / 4 + 1]! += text.length;
  };
  const end = () => {
    for (const name of more) write(name, `${name} after ${words[STATE / 4]} letters`, 0);
  };

  const go = (): number => {
    for (;;) {
      engine.texliveCheckpoint?.(0);
      const position = words[STATE / 4]!;
      engine.onCommand?.(position);
      engine.commands++;
      const inner = words[STATE / 4 + 3]!;
      const included = inner ? letter('other.tex', inner - 1) : '';
      words[STATE / 4 + 3] = included ? inner + 1 : 0;
      const c = included || letter('main.tex', position);
      if (!included) words[STATE / 4] = position + 1;
      if (c === '') break;
      if (c === '!') {
        end();
        throw new Exit(1);
      }
      if (c === '*') for (;;) put('*');
      if (c === '\\' && !included) words[STATE / 4 + 3] = 1;
      else put(c);
      words[STATE / 4 + 2] = (words[STATE / 4 + 2]! * 31 + c.charCodeAt(0)) | 0;
    }
    put(`[${words[STATE / 4 + 2]}]`);
    end();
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
