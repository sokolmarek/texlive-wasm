/**
 * Times pdfTeX on documents that look like real ones, to compare two builds of it.
 *
 *   npx tsx bench/measure.ts <engine folder> <tar,tar,…> [--doc thesis9] [--runs 5]
 *
 * Prints what a pass over the whole document takes, what a pass after an edit in its
 * middle takes, and a digest of the PDF: the same one for a build that is only faster.
 * Take the best of several runs, on a machine that does nothing else.
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { documentOf } from './documents.mjs';
import { ARGS, loadEngine, loadTree } from './engine';

const {
  values: opt,
  positionals: [folder, archives],
} = parseArgs({
  allowPositionals: true,
  options: {
    doc: { type: 'string', default: 'thesis9' },
    runs: { type: 'string', default: '5' },
  },
});
const files = new Map<string, Uint8Array>();
for (const [path, body] of documentOf(opt.doc)) files.set(path, Buffer.from(body as string));

const start = await loadEngine(folder!, loadTree(archives!.split(',')));
const plain = await start({ maxBytes: 0 });
const resuming = await start();
const args = [...ARGS, '-interaction=nonstopmode', '-synctex=-1', 'main.tex'];
const pass = async (session: typeof plain) => {
  const began = performance.now();
  const result = await session.run({ args, files });
  const ms = performance.now() - began;
  for (const [path, body] of result.outputs) {
    if (/\.(aux|toc|lof|lot|out|nav|snm)$/.test(path)) files.set(path, body);
  }
  return { ...result, ms };
};

// The first two passes write the references that the others read.
await pass(plain);
let last = await pass(plain);
const pages = /Output written on main\.pdf \((\d+) page/.exec(last.stdout.replace(/\n/g, ''))?.[1];
if (!pages) throw new Error(last.stdout.slice(-2000));

const whole: number[] = [];
const edits: number[] = [];
let reused = 0;
await pass(resuming);
const names = [...files.keys()].filter((path) => path.endsWith('.tex') && path !== 'main.tex');
const path = names.sort()[names.length >> 1] ?? 'main.tex';
const text = Buffer.from(files.get(path)!).toString('latin1');
const at = text.indexOf(' the ', text.length >> 1);
for (let i = 0; i < +opt.runs; i++) {
  files.set(path, Buffer.from(text, 'latin1'));
  last = await pass(plain);
  whole.push(last.ms);
  await pass(resuming);
  files.set(path, Buffer.from(`${text.slice(0, at)} x${text.slice(at)}`, 'latin1'));
  const edited = await pass(resuming);
  edits.push(edited.ms);
  reused = edited.reused;
}
const pdf = Buffer.from(last.outputs.get('main.pdf')!)
  .toString('latin1')
  .replace(/\/(?:CreationDate|ModDate) ?\([^)]*\)|\/ID ?\[[^\]]*\]/g, '');
const best = (times: number[]) => `${Math.min(...times).toFixed(0)} ms`;
console.log(
  `${opt.doc}, ${pages} pages: ${best(whole)}, after an edit ${best(edits)} ` +
    `(${(100 * reused).toFixed(0)} % reused), ` +
    `engine ${(statSync(join(folder!, 'pdflatex.wasm')).size / 1024).toFixed(0)} KB, ` +
    `PDF ${createHash('sha256').update(pdf, 'latin1').digest('hex').slice(0, 12)}`,
);
