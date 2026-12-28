/**
 * Edits documents at random and checks that a run that resumes gives exactly what
 * a run from the start gives: PDF, log, aux files, SyncTeX.
 *
 *   npx tsx bench/resume-check.ts <engine folder> <tar,tar,…> [--doc thesis9] [--edits 20] [--seed 1]
 *
 * --doc is the name of a made up document, or a folder with a main.tex.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { documentOf } from './documents.mjs';
import { ARGS, loadEngine, loadTree } from './engine';
import type { SessionResult } from '../src/core/session';
import type { Preview } from '../src/core/types';

const {
  values: opt,
  positionals: [folder, archives],
} = parseArgs({
  allowPositionals: true,
  options: {
    doc: { type: 'string', default: 'thesis9' },
    edits: { type: 'string', default: '20' },
    seed: { type: 'string', default: '1' },
    gap: { type: 'string', default: '50' },
    mb: { type: 'string', default: '160' },
    quiet: { type: 'boolean', default: false },
    /** Folder for the previews, each with the PDF file of the whole run. */
    previews: { type: 'string' },
    /** Edits that stay close to each other, as when somebody types. */
    typing: { type: 'boolean', default: false },
  },
});
let seed = +opt.seed!;
const random = (n: number) => (
  (seed = (seed * 1103515245 + 12345) & 0x7fffffff),
  Math.floor((seed / 0x80000000) * n)
);
const encode = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const sources = new Map<string, Uint8Array>();
for (const [p, c] of documentOf(opt.doc!)) sources.set(p, typeof c === 'string' ? encode(c) : c);

const start = await loadEngine(folder!, loadTree(archives!.split(',')));
const resuming = await start({ gapMs: +opt.gap!, maxBytes: +opt.mb! * 1048576 });
const plain = await start({ maxBytes: 0 });
const args = [...ARGS, '-interaction=nonstopmode', '-synctex=-1', 'main.tex'];

const AUX = /\.(aux|toc|lof|lot|out|nav|snm|vrb|idx)$/;
const stable = (path: string, b: Uint8Array) =>
  path.endsWith('.pdf')
    ? decode(b).replace(/\/(?:CreationDate|ModDate) ?\([^)]*\)|\/ID ?\[[^\]]*\]/g, '')
    : decode(b).replace(/ {1,2}\d{1,2} [A-Z]{3} \d{4} \d\d:\d\d/, '');
function compare(a: SessionResult, b: SessionResult): string[] {
  const wrong: string[] = [];
  // Two runs that fail in the same way prove nothing.
  if (!/Output written on main\.pdf/.test(b.stdout.replace(/\n/g, '')))
    wrong.push(`no PDF: ${b.stdout.slice(-600)}${b.stderr.slice(-600)}`);
  if (a.exitCode !== b.exitCode) wrong.push(`exit ${a.exitCode} instead of ${b.exitCode}`);
  if (a.stdout !== b.stdout) wrong.push('stdout');
  if ([...a.outputs.keys()].sort().join() !== [...b.outputs.keys()].sort().join())
    wrong.push(`files ${[...a.outputs.keys()]} instead of ${[...b.outputs.keys()]}`);
  for (const [path, bytes] of a.outputs) {
    const other = b.outputs.get(path);
    if (other && stable(path, bytes) !== stable(path, other)) wrong.push(path);
  }
  return wrong;
}

/** One edit as a person makes it, somewhere in the text. */
let place: { path: string; share: number } | null = null;
function edit(): string {
  const names = [...sources.keys()].filter((p) => p.endsWith('.tex'));
  const path = opt.typing && place ? place.path : names[random(names.length)]!;
  const text = decode(sources.get(path)!);
  const words = [...text.matchAll(/(?<=[a-z] )[a-z]{4,}(?= [a-z0-9])/g)];
  if (!words.length) return edit();
  const near =
    opt.typing && place ? Math.floor(place.share * words.length) + random(3) : random(words.length);
  const at = words[Math.min(near, words.length - 1)]!.index!;
  place = random(8) ? { path, share: near / words.length } : null;
  const what = opt.typing ? random(3) : random(6);
  const insert = ['more ', 'x', '\n\nA new paragraph.\n\n', '$x^2$ ', '\\undefinedcommand ', ''][
    what
  ]!;
  const removed = what === 5 ? 1 + random(200) : 0;
  sources.set(path, Buffer.from(text.slice(0, at) + insert + text.slice(at + removed), 'latin1'));
  return `${path}@${Math.round((100 * at) / text.length)}% ${JSON.stringify(insert)}${removed ? ` -${removed}` : ''}`;
}

const carry = new Map<string, Uint8Array>();
let bad = 0;
let cancelled = 0;
const timed = async <T>(f: () => Promise<T>): Promise<[T, number]> => {
  const t = performance.now();
  const r = await f();
  return [r, performance.now() - t];
};
for (let i = 0; i <= +opt.edits!; i++) {
  const what = i ? edit() : 'first';
  for (let pass = 1; pass <= 3; pass++) {
    const files = new Map([...sources, ...carry]);
    if (random(3) === 0) {
      const stop = setTimeout(() => resuming.cancel(), 20 + random(300));
      const cut = await resuming.run({ args, files }).then(
        () => false,
        (e) => {
          if (e.name !== 'EngineCancelledError') throw e;
          return true;
        },
      );
      clearTimeout(stop);
      if (cut) cancelled++;
    }
    const previews: (Preview & { ms: number })[] = [];
    const began = performance.now();
    const preview = {
      show: (p: Preview) => void previews.push({ ...p, ms: performance.now() - began }),
      ...(random(2) ? { page: random(60) } : {}),
    };
    const [a, ta] = await timed(() =>
      resuming.run({ args, files, ...(opt.previews ? { preview } : {}) }),
    );
    const [b, tb] = await timed(() => plain.run({ args, files }));
    const wrong = compare(a, b);
    if (wrong.length) bad++;
    if (!opt.quiet || wrong.length)
      console.log(
        `${String(i).padStart(3)}.${pass} ${ta.toFixed(0).padStart(5)} ms of ${tb.toFixed(0).padStart(5)}, reused ${(100 * a.reused).toFixed(0).padStart(3)} %, ${(resuming.size / 1048576).toFixed(0)} MB  ${what} ${wrong.length ? `DIFFERENT: ${wrong.join('; ')}` : ''}`,
      );
    for (const [n, p] of previews.entries()) {
      const name = `${opt.previews}/${i}.${pass}`;
      writeFileSync(`${name}-${n}-${p.pages}.pdf`, p.pdf);
      writeFileSync(`${name}.pdf`, b.outputs.get('main.pdf')!);
      if (!opt.quiet)
        console.log(`        preview of ${p.pages} pages after ${p.ms.toFixed(0)} ms`);
    }
    const changed = [...b.outputs].filter(([p]) => AUX.test(p));
    for (const [p, x] of changed) carry.set(p, x);
    if (!changed.length) break;
  }
}
console.log(
  `${bad ? `${bad} runs were different` : 'every run was the same as from the start'} (${cancelled} cancelled in between)`,
);
process.exit(bad ? 1 : 0);
