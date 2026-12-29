/**
 * The built package in a real browser: a worker, the RPC boundary and the real
 * engine, which the unit tests replace and the Node smokes go around.
 *
 *   npm run build && node scripts/smoke-browser.mjs <folder with pdflatex.js> <tds.tar.gz> [more.tar …]
 *
 * CHROME names the browser (default: google-chrome).
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { thesis } from '../bench/documents.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const [engine, ...archives] = process.argv.slice(2);
if (!engine || !archives.length) {
  console.error('usage: smoke-browser.mjs <engine folder> <tds.tar.gz> [more.tar ...]');
  process.exit(2);
}

/** Runs in the page. */
async function page(archives) {
  const { createEngine, createBundleFs } = await import('/dist/index.js');
  const lines = [];
  const check = (what, ok, more = '') => {
    lines.push(`${ok ? 'ok  ' : 'FAIL'} ${what} ${more}`);
    if (!ok) lines.failed = true;
  };
  const timed = async (work) => {
    const from = performance.now();
    const result = await work().catch((error) => ({ error }));
    return { ...result, ms: Math.round(performance.now() - from) };
  };
  const asset = (path) => new URL(path, location.href).href;
  const vfs = [];
  for (const more of archives.slice(1)) {
    const bundle = await createBundleFs({ bundleUrl: asset(more) });
    vfs.push({ ...bundle, read: async (p) => (await bundle.read(p))?.slice() ?? null });
  }
  const create = (config) =>
    createEngine('pdflatex', {
      enginePath: asset('/engine/pdflatex.wasm'),
      bundleUrl: asset(archives[0]),
      vfs,
      ...config,
    });
  const args = ['-interaction=nonstopmode', '-synctex=-1', 'main.tex'];
  const list = (files) => [...files].map(([path, content]) => ({ path, content }));
  const text = (bytes) => new TextDecoder('latin1').decode(bytes);
  const same = (a, b) => {
    const plain = (r) =>
      text(r.outputs.get('main.pdf')).replace(
        /\/(CreationDate|ModDate) ?\([^)]*\)|\/ID ?\[[^\]]*\]/g,
        '',
      );
    return plain(a) === plain(b);
  };

  const starting = performance.now();
  const tex = await create();
  check('starts', tex.isReady(), `${Math.round(performance.now() - starting)} ms`);
  const load = async (chapters) =>
    new Map(
      (await (await fetch(`/document/${chapters}`)).json()).map(([path, base64]) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        return [path, path.endsWith('.tex') ? text(bytes) : bytes];
      }),
    );
  const early = new AbortController();
  setTimeout(() => early.abort(), 30);
  const unborn = await timed(() => create({ signal: early.signal }));
  check('loading can be aborted', /aborted/.test(unborn.error?.message), `${unborn.ms} ms`);
  const files = await load(9);
  let last;
  for (let pass = 1; pass <= 4; pass++) {
    last = await timed(() => tex.run({ args, files: list(files), lazyFetch: false }));
    if (last.error) throw last.error;
    check(`pass ${pass}`, last.exitCode === 0, `${last.ms} ms, reused ${last.reused.toFixed(2)}`);
    const again = [...last.outputs].filter(([path]) => /\.(aux|toc|lof|lot|out)$/.test(path));
    if (!again.length) break;
    for (const [path, bytes] of again) files.set(path, bytes);
  }

  const chapter = [...files.keys()].find((path) => /ch08/.test(path));
  const edit = (word) =>
    files.set(chapter, files.get(chapter).replace(/(?<=[a-z] )[a-z]{4,}/, word));
  edit('something');
  const edited = await timed(() => tex.run({ args, files: list(files), lazyFetch: false }));
  check(
    'an edit repeats less',
    edited.reused > 0.3,
    `${edited.ms} ms, reused ${edited.reused.toFixed(2)}`,
  );
  const plain = await create({ restorePoints: false });
  const whole = await timed(() => plain.run({ args, files: list(files), lazyFetch: false }));
  check(
    'without restore points the PDF is the same',
    same(edited, whole) && whole.reused === 0,
    `${whole.ms} ms`,
  );
  await plain.dispose();

  files.set(
    'main.tex',
    files.get('main.tex').replace('\\begin{document}', '\\relax\\begin{document}'),
  );
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 150);
  const cut = await timed(() =>
    tex.run({ args, files: list(files), lazyFetch: false, signal: abort.signal }),
  );
  check(
    'an abort stops the run',
    /aborted/.test(cut.error?.message) && cut.ms < 400,
    `${cut.ms} ms`,
  );
  check('and leaves the engine ready', tex.isReady());
  const after = await timed(() => tex.run({ args, files: list(files), lazyFetch: false }));
  check(
    'the next run goes on',
    after.exitCode === 0 && after.reused > 0,
    `${after.ms} ms, reused ${after.reused?.toFixed(2)}`,
  );

  const one = (body) => [
    {
      path: 'main.tex',
      content: `\\documentclass{article}\\begin{document}${body}\\end{document}`,
    },
  ];
  const endless = await timed(() =>
    tex.run({
      args,
      files: one('\\loop\\message{again and again}\\iftrue\\repeat'),
      lazyFetch: false,
      maxOutputBytes: 2e6,
    }),
  );
  check(
    'output without end is stopped',
    endless.error?.name === 'EngineOutputLimitError' && tex.isReady(),
    `${endless.ms} ms ${endless.error?.message}`,
  );

  const missing = await timed(() =>
    tex.run({ args, files: one('\\input{added}'), lazyFetch: false }),
  );
  check('a file that is not there is an error', missing.exitCode !== 0);
  await tex.addFiles([{ path: 'tex/latex/added/added.tex', content: 'It is here now.' }]);
  const added = await timed(() =>
    tex.run({ args, files: one('\\input{added}'), lazyFetch: false }),
  );
  check('until it is added', added.exitCode === 0, `${added.ms} ms`);

  const long = await load(60);
  const told = [];
  const onProgress = (p) => told.push(p);
  const first = await timed(() =>
    tex.run({ args, files: list(long), lazyFetch: false, onProgress }),
  );
  const output = told.map((p) => p.output).join('');
  check(
    'progress comes while it works',
    told.length > first.ms / 300 && told.at(-1).pages > 50 && first.stdout.startsWith(output),
    `${told.length} times, up to page ${told.at(-1)?.pages}`,
  );
  const fifth = [...long.keys()].find((path) => /ch05/.test(path));
  long.set(fifth, long.get(fifth).replace(/(?<=[a-z] )[a-z]{4,}/, 'something'));
  const seen = [];
  const started = performance.now();
  const onPreview = ({ pdf, pages }) =>
    seen.push({
      pages,
      whole: /%%EOF\s*$/.test(text(pdf)),
      ms: Math.round(performance.now() - started),
    });
  const shown = await timed(() =>
    tex.run({ args, files: list(long), lazyFetch: false, onPreview }),
  );
  check(
    'the edited page comes before the document',
    first.exitCode === 0 && seen.length === 1 && seen[0].whole && seen[0].ms < shown.ms / 2,
    `${JSON.stringify(seen)} of ${shown.ms} ms`,
  );

  const stuck = await timed(() =>
    tex.run({ args, files: one('\\def\\x{\\x}\\x'), lazyFetch: false, timeoutMs: 500 }),
  );
  check(
    'a macro without end costs the worker',
    /timeoutMs/.test(stuck.error?.message) && !tex.isReady(),
    `${stuck.ms} ms`,
  );
  return lines;
}

const TYPES = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  wasm: 'application/wasm',
  html: 'text/html',
};
const names = archives.map((path, i) => `/tds/${i}-${basename(path)}`);
const html = `<!doctype html><script type="importmap">{"imports":{"comlink":"/node_modules/comlink/dist/esm/comlink.mjs"}}</script>
<script type="module">
const send = (body) => fetch('/result', { method: 'POST', body: JSON.stringify(body) });
(${page})(${JSON.stringify(names)}).then((lines) => send({ lines, failed: !!lines.failed }), (e) => send({ lines: [String(e?.stack ?? e)], failed: true }));
</script>`;

const profile = mkdtempSync(join(tmpdir(), 'texlive-wasm-browser-'));
let browser;
const finish = async (code) => {
  server.close();
  const gone = new Promise((resolve) => browser.once('exit', resolve));
  // With the processes it started, which would go on writing into the profile.
  process.kill(-browser.pid);
  await gone;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(code);
};
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  if (path === '/result') {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      response.end();
      const { lines, failed } = JSON.parse(body);
      console.log(lines.join('\n'));
      void finish(failed ? 1 : 0);
    });
    return;
  }
  const send = (bytes, type) => {
    response.setHeader('content-type', type ?? 'application/octet-stream');
    response.end(bytes);
  };
  if (path === '/') return send(html, TYPES.html);
  if (path.startsWith('/document/')) {
    const document = [...thesis(Number(path.slice(10)))].map(([name, content]) => [
      name,
      Buffer.from(content).toString('base64'),
    ]);
    return send(JSON.stringify(document));
  }
  const known = names.indexOf(path);
  try {
    const file =
      known >= 0
        ? archives[known]
        : path.startsWith('/engine/')
          ? join(engine, normalize(path.slice(7)))
          : join(REPO, normalize(path));
    send(readFileSync(file), TYPES[path.split('.').pop()]);
  } catch {
    response.statusCode = 404;
    response.end();
  }
});
server.listen(0, '127.0.0.1', () => {
  browser = spawn(
    process.env.CHROME ?? 'google-chrome',
    [
      '--headless=new',
      '--no-first-run',
      '--disable-gpu',
      `--user-data-dir=${profile}`,
      `http://127.0.0.1:${server.address().port}/`,
    ],
    { stdio: 'ignore', detached: true },
  );
  setTimeout(() => {
    console.error('FAIL: no answer after 90 seconds');
    void finish(1);
  }, 90_000).unref();
});
