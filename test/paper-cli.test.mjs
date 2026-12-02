import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';

const exec = promisify(execFile);

test('Linux runner persists an emergency stop and reports an untouched 50 USDT initial balance', {
  skip: process.platform !== 'linux',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const poll = () => exec(process.execPath, ['scripts/paper-forward.mjs', '--once', path]);
  await poll();
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await writeFile(path + '.halt', '');
  await poll();
  const saved = await readFile(path, 'utf8');
  await rm(path + '.halt');
  await poll();
  assert.equal(await readFile(path, 'utf8'), saved);
  const { stdout } = await exec(process.execPath, ['scripts/paper-status.mjs', path]);
  const status = JSON.parse(stdout);
  assert.equal(status.killSwitch, true);
  assert.equal(status.cash, 50);
  assert.equal(status.trades, 0);
  assert.equal(status.closedBarsPending, 0);
  assert.equal(status.processedDataFreshness, 'waiting_for_first_bar');
  assert.equal(status.lastProcessedBarAgeMs, null);
  assert.equal(status.lastClosedTrade, null);
});
