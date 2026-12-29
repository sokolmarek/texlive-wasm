#!/usr/bin/env node
/**
 * dist-tags.mjs: the npm dist-tags for the version in package.json, the one for
 * `npm publish` first.
 *
 * `latest` is what a bare `npm install` takes. While there is no stable version
 * it has to be the newest prerelease: npm does not move it by itself, and an old
 * one downloads its engines from an address that is gone.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// What follows a + is about the build, and can have a hyphen as well.
const isPrerelease = (version) => version.split('+')[0].includes('-');

/** `published` are all versions of the package on npm. */
export function distTags(version, published) {
  if (!isPrerelease(version)) return ['latest'];
  return published.every(isPrerelease) ? ['latest', 'next'] : ['next'];
}

/** The versions on npm. Not knowing them is an error: `latest` could go backwards. */
export async function publishedVersions(name, registry = 'https://registry.npmjs.org') {
  const response = await fetch(`${registry}/${name.replace('/', '%2f')}`);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`${registry} answers ${response.status} for ${name}`);
  return Object.keys((await response.json()).versions);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { name, version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  console.log(distTags(version, await publishedVersions(name)).join(' '));
}
