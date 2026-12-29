import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript without types
import * as distTagsModule from '../scripts/dist-tags.mjs';

const { distTags, publishedVersions } = distTagsModule as {
  distTags(version: string, published: string[]): string[];
  publishedVersions(name: string, registry: string): Promise<string[]>;
};

describe('the dist-tags of a version', () => {
  const prereleases = ['0.2.3-alpha', '0.2.4-alpha'];

  it('give a bare npm install the newest prerelease until there is a stable version', () => {
    expect(distTags('0.2.5-alpha', [])).toEqual(['latest', 'next']);
    expect(distTags('0.2.5-alpha', prereleases)).toEqual(['latest', 'next']);
    expect(distTags('0.2.5-alpha', [...prereleases, '0.2.4-beta+build'])).toEqual([
      'latest',
      'next',
    ]);
  });

  it('keep later prereleases away from it', () => {
    expect(distTags('0.4.0-alpha', [...prereleases, '0.3.0'])).toEqual(['next']);
    expect(distTags('0.4.0-alpha', [...prereleases, '0.3.0+build-1'])).toEqual(['next']);
  });

  it('are only latest for a stable version', () => {
    expect(distTags('0.3.0', prereleases)).toEqual(['latest']);
    expect(distTags('0.3.1+build-1', ['0.3.0'])).toEqual(['latest']);
  });

  it('need an answer from the registry', async () => {
    const asked: string[] = [];
    let status = 200;
    const server = createServer((request, response) => {
      asked.push(request.url!);
      response.writeHead(status).end(JSON.stringify({ versions: { '0.2.4-alpha': {} } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const versions = () =>
      publishedVersions('@a/b', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    try {
      expect(await versions()).toEqual(['0.2.4-alpha']);
      expect(asked).toEqual(['/@a%2fb']);
      status = 404;
      expect(await versions()).toEqual([]);
      status = 503;
      await expect(versions()).rejects.toThrow(/answers 503 for @a\/b/);
    } finally {
      server.close();
    }
  });
});

describe('the job that publishes to npm', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/release.yml', import.meta.url),
    'utf8',
  );
  const job = workflow.slice(workflow.indexOf('\n  publish-npm:'));

  it('takes the tags from the script, and fails without them', () => {
    expect(job).toMatch(/^ +tags=\$\(node scripts\/dist-tags\.mjs\)$/m);
    expect(job).toMatch(/npm publish --access public --tag "\$first"/);
    expect(job).toMatch(/npm dist-tag add [^\n]+ "\$tag" \|\|/);
  });

  it('runs on what trusted publishing asks for', () => {
    const node = Number(/node-version: (\d+)/.exec(job)![1]);
    expect(node).toBeGreaterThanOrEqual(24);
    // Older ones cannot move a dist-tag without a token.
    const [, major, minor] = /npm install -g 'npm@\^(\d+)\.(\d+)\./.exec(job)!;
    expect([Number(major), Number(minor)]).toEqual([11, 21]);
    expect(job).toContain('id-token: write');
  });
});
