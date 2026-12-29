import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const json = (name: string) => JSON.parse(readFileSync(join(__dirname, '..', name), 'utf8'));

it('package-lock.json has the name and the version of the package', () => {
  const { name, version } = json('package.json');
  const lock = json('package-lock.json');
  expect(lock).toMatchObject({ name, version, packages: { '': { name, version } } });
});
