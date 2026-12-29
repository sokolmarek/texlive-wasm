import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTar } from './helpers';

const CLI = join(__dirname, '../scripts/cli.cjs');
const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as {
  name: string;
  version: string;
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'texlive-wasm-cli-'));
  mkdirSync(join(dir, 'release'));
  // The CLI has no other way to the release than fetch().
  writeFileSync(
    join(dir, 'fetch.cjs'),
    `const { existsSync, readFileSync } = require('node:fs');
     globalThis.fetch = async (url) => {
       const file = ${JSON.stringify(join(dir, 'release'))} + '/' + url.split('/').pop();
       return existsSync(file)
         ? new Response(readFileSync(file))
         : new Response('', { status: 404 });
     };`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function release(version: string, assets: string[]): void {
  const checksums: Record<string, { size: number; sha256: string }> = {};
  for (const name of assets) {
    const path = name.startsWith('texmf') ? `texmf/${name}.txt` : `${name}.txt`;
    const bytes = gzipSync(name.endsWith('.tar.gz') ? buildTar([{ path, content: 'x' }]) : 'x');
    writeFileSync(join(dir, 'release', name), bytes);
    checksums[name] = {
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  writeFileSync(
    join(dir, 'release/checksums.json'),
    JSON.stringify({ version, assets: checksums }),
  );
}

function cli(...args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      ['--require', join(dir, 'fetch.cjs'), CLI, ...args],
      { cwd: dir },
      (error, _stdout, stderr) => done({ code: error ? 1 : 0, stderr }),
    );
  });
}

const RELEASE = [
  'pdflatex-emscripten.tar.gz',
  'icudt78l.dat.gz',
  'texmf-core-pdflatex.tar.gz',
  'texmf-languages-pdflatex.tar.gz',
  'texmf-pdflatex.tar.gz',
  'texmf.tar.gz',
];

describe('download-assets', () => {
  it('refuses a release of another version, and names the package to install instead', async () => {
    release('v0.0.1-alpha', ['pdflatex-emscripten.tar.gz']);
    const { code, stderr } = await cli('download-assets', '--tag', 'v0.0.1-alpha');
    expect(code).toBe(1);
    expect(stderr).toContain(`npm i ${pkg.name}@0.0.1-alpha`);
    expect(existsSync(join(dir, 'public/texlive-wasm/pdflatex-emscripten.tar.gz.txt'))).toBe(false);
  });

  it('refuses an option that it does not know, instead of making a folder of that name', async () => {
    release(`v${pkg.version}`, RELEASE);
    const { code, stderr } = await cli('download-assets', '--asset', 'pdflatex-emscripten');
    expect(code).toBe(1);
    expect(stderr).toContain('unknown option --asset');
    expect(existsSync(join(dir, '--asset'))).toBe(false);
  });

  it('takes everything but the bundles whose files texmf.tar.gz has too', async () => {
    release(`v${pkg.version}`, RELEASE);
    const { code } = await cli('download-assets');
    expect(code).toBe(0);
    const has = (path: string) => existsSync(join(dir, 'public/texlive-wasm', path));
    expect(has('pdflatex-emscripten.tar.gz.txt')).toBe(true);
    expect(has('icudt78l.dat')).toBe(true);
    expect(has('texmf-core-pdflatex.tar.gz')).toBe(true);
    expect(has('texmf.tar.gz')).toBe(true);
    expect(has('texmf/texmf.tar.gz.txt')).toBe(true);
    expect(has('texmf-pdflatex.tar.gz')).toBe(false);
    expect(has('texmf-languages-pdflatex.tar.gz')).toBe(false);
  });

  it('takes what --assets names, with or without the suffix, into the given folder', async () => {
    release(`v${pkg.version}`, RELEASE);
    const names = 'pdflatex-emscripten,icudt78l,texmf-core-pdflatex.tar.gz';
    const { code } = await cli('download-assets', '--assets', names, './static/tex');
    expect(code).toBe(0);
    const has = (path: string) => existsSync(join(dir, 'static/tex', path));
    expect(has('pdflatex-emscripten.tar.gz.txt')).toBe(true);
    expect(has('icudt78l.dat')).toBe(true);
    expect(has('texmf-core-pdflatex.tar.gz')).toBe(true);
    expect(has('texmf.tar.gz')).toBe(false);
  });
});
