// The archives of a frozen TeX Live that the tree gets on top of what
// fetch-tds.sh collects, each pinned by its size and its SHA-512 digest.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINS_FILE = fileURLToPath(new URL('../data/texlive-packages.json', import.meta.url));
const AT_ONCE = 6;

export const readPins = () => JSON.parse(readFileSync(PINS_FILE, 'utf8'));

/** What xz made smaller, which Node cannot unpack. The tar of macOS and Windows can. */
export function unxz(bytes) {
  for (const [program, ...args] of [
    ['xz', '-dc'],
    ['tar', '-cf', '-', '@-'],
  ]) {
    const { status, stdout } = spawnSync(program, args, { input: bytes, maxBuffer: 2 ** 30 });
    if (status === 0) return stdout;
  }
  throw new Error('Unpacking the TeX Live archives needs xz. Please install it (xz-utils).');
}

/** The files of an unpacked tar as `[path, body]`. */
export function* tarFiles(tar) {
  let longName = '';
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const field = (from, length) =>
      tar.toString('utf8', at + from, at + from + length).replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12), 8) || 0;
    const type = field(156, 1);
    const body = tar.subarray(at + 512, at + 512 + size);
    const prefix = field(257, 5) === 'ustar' ? field(345, 155) : '';
    const name = longName || (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = type === 'L' ? body.toString('utf8').replace(/\0.*$/s, '') : '';
    if (type === '' || type === '0') yield [name, body];
    else if (type !== '5' && type !== 'L') throw new Error(`${name} is not a file (${type})`);
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

/** The files of a TeX Live archive by their path in a TeX tree. */
export function openArchive(bytes) {
  const files = new Map();
  for (const [name, body] of tarFiles(unxz(bytes))) {
    const path = name.replace(/^(\.\/)?(texmf-dist\/)?/, '');
    if (path.split('/').includes('..')) throw new Error(`${name} points out of the tree`);
    files.set(path, body);
  }
  return files;
}

/** What installing an archive has to do besides unpacking it. */
export function actions(files, verb) {
  const [, about] = [...files].find(([path]) => path.startsWith('tlpkg/tlpobj/')) ?? [];
  if (!about) throw new Error('An archive has no description of itself');
  return [...about.toString('utf8').matchAll(/^execute (\S+)\s+(.+)$/gm)]
    .filter(([, name]) => name.startsWith(verb))
    .map(([, , rest]) => rest);
}

/** The bytes, or an error when they are not those that `pin` describes. */
export function verified(name, bytes, pin) {
  const sha512 = createHash('sha512').update(bytes).digest('hex');
  if (bytes.length !== pin.size || sha512 !== pin.sha512) {
    throw new Error(`${name} is not the pinned archive (${bytes.length} bytes, SHA-512 ${sha512})`);
  }
  return bytes;
}

/** The file from the first of the servers that has it. */
export async function fromFirst(urls, check = (bytes) => bytes) {
  let reason;
  for (const url of urls) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return check(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      reason = e;
    }
  }
  throw reason;
}

/** The pinned archives of a group, unpacked, by name. Downloads stay in `cache`. */
export async function openGroup(group, { urls }, cache) {
  const pins = Object.entries(group);
  mkdirSync(cache, { recursive: true });
  const bytes = {};
  const waiting = [...pins];
  const get = async (name, pin) => {
    const path = join(cache, `${name}.tar.xz`);
    try {
      return verified(name, readFileSync(path), pin);
    } catch {
      const fresh = await fromFirst(
        urls.map((url) => `${url}/archive/${name}.tar.xz`),
        (body) => verified(name, body, pin),
      );
      writeFileSync(`${path}.part`, fresh);
      renameSync(`${path}.part`, path);
      return fresh;
    }
  };
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        bytes[next[0]] = await get(...next);
      }
    }),
  );
  return Object.fromEntries(pins.map(([name]) => [name, openArchive(bytes[name])]));
}
