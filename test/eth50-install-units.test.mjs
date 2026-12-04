import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';

const exec = promisify(execFile);
const units = ['eth50-paper.service', 'eth50-paper-health.service', 'eth50-paper-health.timer'];

test('ETH50 unit staging copies only the expected files and can be repeated', {
  skip: process.platform !== 'linux',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'eth50-units-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stage = () => exec('bash', ['scripts/eth50-install-units.sh', '--stage', dir]);
  await stage();
  await stage();
  assert.deepEqual((await readdir(dir)).sort(), [...units].sort());
  for (const unit of units) {
    assert.equal(await readFile(join(dir, unit), 'utf8'), await readFile(join('deploy', unit), 'utf8'));
  }
});

test('ETH50 unit staging leaves local conflicts in place before writing any file', {
  skip: process.platform !== 'linux',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'eth50-units-conflict-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stage = () => exec('bash', ['scripts/eth50-install-units.sh', '--stage', dir]);
  const unit = units.at(-1);
  const target = join(dir, unit);
  await writeFile(target, '# local unit');
  await assert.rejects(stage(), { code: 1 });
  assert.deepEqual(await readdir(dir), [unit]);
  assert.equal(await readFile(target, 'utf8'), '# local unit');

  await rm(target);
  await symlink(join(dir, 'missing'), target);
  await assert.rejects(stage(), { code: 1 });
  assert.deepEqual(await readdir(dir), [unit]);
});
