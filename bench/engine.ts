/** Loads an engine and a TeX tree in Node, for the measurements and checks here. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { buildLsR } from '../src/core/lsr';
import { Session, type SessionModule, type SessionOptions } from '../src/core/session';

function* tar(bytes: Uint8Array): Generator<[string, Uint8Array]> {
  const text = (at: number, n: number) =>
    Buffer.from(bytes.buffer, bytes.byteOffset + at, n)
      .toString('latin1')
      .replace(/\0.*$/s, '');
  let long: string | null = null;
  for (let at = 0; at + 512 <= bytes.length && bytes[at]; ) {
    const size = parseInt(text(at + 124, 12), 8) || 0;
    const prefix = text(at + 345, 155);
    const type = bytes[at + 156];
    const body = bytes.subarray(at + 512, at + 512 + size);
    if (type === 76) long = Buffer.from(body).toString('utf8').replace(/\0+$/, '');
    else if (type === 120)
      long = /\d+ path=(.*)\n/.exec(Buffer.from(body).toString('utf8'))?.[1] ?? long;
    else {
      if (type === 48 || type === 0)
        yield [long ?? (prefix ? `${prefix}/` : '') + text(at, 100), body];
      long = null;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

/** Later archives win. */
export function loadTree(archives: string[]): Map<string, Uint8Array> {
  const tree = new Map<string, Uint8Array>();
  for (const name of archives) {
    const raw = readFileSync(name);
    for (const [path, bytes] of tar(name.endsWith('.gz') ? gunzipSync(raw) : raw)) {
      tree.set(path.replace(/^(?:\.\/)?(?:texmf\/)?/, ''), bytes);
    }
  }
  tree.set('ls-R', new TextEncoder().encode(buildLsR(tree.keys())));
  return tree;
}

/** What the worker passes to every TeX program, see standardArgs there. */
export const ARGS = [
  '-fmt=/texmf-dist/web2c/pdftex/pdflatex.fmt',
  '-cnf-line=TEXMFCNF=/texmf-dist/web2c',
  '-cnf-line=TEXMF=/texmf-dist',
  '-cnf-line=TEXMFDIST=/texmf-dist',
  '-cnf-line=TEXMFDBS=/texmf-dist',
  '-cnf-line=TEXINPUTS=.;!!/texmf-dist/tex//',
  '-cnf-line=TFMFONTS=!!/texmf-dist/fonts/tfm//',
  '-cnf-line=VFFONTS=!!/texmf-dist/fonts/vf//',
  '-cnf-line=T1FONTS=!!/texmf-dist/fonts/type1//',
  '-cnf-line=ENCFONTS=!!/texmf-dist/fonts/enc//',
  '-cnf-line=TEXFONTMAPS=!!/texmf-dist/fonts/map//',
];

export async function loadEngine(folder: string, tree: Map<string, Uint8Array>) {
  const factory = (await import(pathToFileURL(resolve(folder, 'pdflatex.js')).href)).default;
  const wasm = await WebAssembly.compile(readFileSync(resolve(folder, 'pdflatex.wasm')));
  return async (options: SessionOptions = {}): Promise<Session> => {
    let session: Session | undefined;
    const module: SessionModule & { FS: { writeFile(path: string, data: Uint8Array): void } } =
      await factory({
        noInitialRun: true,
        thisProgram: '/bin/pdflatex',
        print: (line: string) => void (session!.stdout += `${line}\n`),
        printErr: (line: string) => void (session!.stderr += `${line}\n`),
        instantiateWasm: (
          imports: WebAssembly.Imports,
          done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void,
        ) => {
          void WebAssembly.instantiate(wasm, imports).then((i) => done(i, wasm));
          return {};
        },
      });
    // kpathsea looks up where its program is.
    module.FS.mkdir('/bin');
    module.FS.writeFile('/bin/pdflatex', new Uint8Array());
    session = new Session(module, options);
    session.mount(tree);
    return session;
  };
}
