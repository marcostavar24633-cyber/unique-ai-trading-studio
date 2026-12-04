import { execFile, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';

const exec = promisify(execFile);

test('72-hour acceptance distinguishes missing, short and complete observations', async t => {
  const { advanceForward, createForward } = await import('../trading/forward.mjs');
  const { lookback } = await import('../trading/strategies.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-acceptance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const barMs = 300_000;
  const lastOpen = Math.floor(Date.now() / barMs) * barMs - barMs;
  const firstOpen = lastOpen + barMs - 72 * 3_600_000;
  const rows = Array.from({ length: lookback + 864 }, (_, i) =>
    [firstOpen + (i - lookback) * barMs, 100, 101, 99, 100, 10]);
  const state = advanceForward(createForward({ startedAt: firstOpen - 1 }), rows, lastOpen + barMs, {
    entryAllowed: () => false,
  });
  const run = () => exec(process.execPath, ['scripts/paper-status.mjs', '--require-72h', path]);
  const archiveRoot = join(dir, 'archives');
  const runnerCommit = 'a'.repeat(40);
  const archive = () => exec(process.execPath, ['scripts/paper-status.mjs', '--archive', path, archiveRoot, runnerCommit]);
  const assertIncomplete = () => assert.rejects(run(), error =>
    error.code === 2 && !JSON.parse(error.stdout).continuousObservation?.reached72Hours);
  await writeFile(path, JSON.stringify(state));
  await assertIncomplete();
  await assert.rejects(archive(), { code: 2 });
  await assert.rejects(stat(archiveRoot), { code: 'ENOENT' });
  state.continuousObservation = { runId: 'acceptance', gateSince: firstOpen, firstOpen: firstOpen + barMs, lastOpen };
  await writeFile(path, JSON.stringify(state));
  await assertIncomplete();
  state.continuousObservation.firstOpen = firstOpen;
  await writeFile(path, JSON.stringify(state));
  const { stdout } = await run();
  assert.equal(JSON.parse(stdout).continuousObservation.reached72Hours, true);
  const [firstArchive, concurrentArchive] = await Promise.all([archive(), archive()]);
  const archivePath = firstArchive.stdout.trim();
  assert.equal(concurrentArchive.stdout.trim(), archivePath);
  assert.equal((await archive()).stdout.trim(), archivePath);
  assert.equal((await readdir(archiveRoot)).length, 1);
  const manifest = JSON.parse(await readFile(join(archivePath, 'manifest.json'), 'utf8'));
  assert.equal(manifest.runnerCommit, runnerCommit);
  assert.equal(manifest.observation.reached72Hours, true);
  const archivedCheckpoint = await readFile(join(archivePath, 'checkpoint.json'));
  const archivedReport = await readFile(join(archivePath, 'report.json'));
  assert.deepEqual(archivedCheckpoint, await readFile(path));
  assert.deepEqual(JSON.parse(archivedReport).journal, []);
  for (const [file, contents] of [['checkpoint.json', archivedCheckpoint], ['report.json', archivedReport]]) {
    assert.equal(manifest.sha256[file], createHash('sha256').update(contents).digest('hex'));
  }
  const preload = join(dir, 'archive-after-wait.mjs');
  await writeFile(preload, `
    import timers from 'node:timers/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { writeFile } from 'node:fs/promises';
    timers.setTimeout = async ms => {
      if (ms !== 60_000) throw Error('Unexpected archive polling interval');
      await writeFile(${JSON.stringify(path)}, ${JSON.stringify(JSON.stringify(state))});
    };
    syncBuiltinESMExports();
  `);
  state.continuousObservation.firstOpen += barMs;
  await writeFile(path, JSON.stringify(state));
  const watched = await exec(process.execPath, ['--import', preload, 'scripts/paper-status.mjs', '--watch-archive', path, archiveRoot], {timeout:3000});
  const watchedReport = JSON.parse(await readFile(join(watched.stdout.trim(), 'report.json'), 'utf8'));
  assert.equal(watchedReport.continuousObservation.reached72Hours, true);
  const verify = () => exec(process.execPath, ['scripts/paper-status.mjs', '--verify-archive', archivePath]);
  assert.deepEqual(JSON.parse((await verify()).stdout), {
    verified: true, observation: manifest.observation, runnerCommit,
  });
  const changedReport = JSON.stringify({ ...JSON.parse(archivedReport), journal: [{ pnl: 1 }] });
  await writeFile(join(archivePath, 'report.json'), changedReport);
  await assert.rejects(verify(), error => error.code === 1 && /Контрольные суммы/.test(error.stderr));
  manifest.sha256['report.json'] = createHash('sha256').update(changedReport).digest('hex');
  await writeFile(join(archivePath, 'manifest.json'), JSON.stringify(manifest));
  await assert.rejects(verify(), error => error.code === 1 && /расходится/.test(error.stderr));
  const changedEquity = JSON.stringify({ ...JSON.parse(archivedReport), equity: 51 });
  await writeFile(join(archivePath, 'report.json'), changedEquity);
  manifest.sha256['report.json'] = createHash('sha256').update(changedEquity).digest('hex');
  await writeFile(join(archivePath, 'manifest.json'), JSON.stringify(manifest));
  await assert.rejects(verify(), error => error.code === 1 && /расходится.*equity/.test(error.stderr));
  await assert.rejects(archive(), error => error.code === 1 && /расходится.*equity/.test(error.stderr));
  assert.equal(await readFile(join(archivePath, 'report.json'), 'utf8'), changedEquity);
  await writeFile(path, '{}');
  await assert.rejects(run(), { code: 1 });
});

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
  assert.equal(status.continuousObservation, null);
  assert.equal(status.lastEntryObservation, null);
  assert.equal(Object.hasOwn(status, 'journal'), false);
  const result = await exec(process.execPath, ['scripts/paper-status.mjs', '--journal', path]);
  assert.deepEqual(JSON.parse(result.stdout), { ...status, journal: [] });
  const csv = await exec(process.execPath, ['scripts/paper-status.mjs', '--journal-csv', path]);
  assert.equal(csv.stdout, 'symbol,side,entry_time_utc,exit_time_utc,entry_price,exit_price,quantity,pnl_usdt,reason\r\n');
});

test('status rejects incompatible checkpoints and reports overdue first candle', async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const state = createForward({ startedAt: Date.now() - 3600000 });
  const status = () => exec(process.execPath, ['scripts/paper-status.mjs', path]);
  await writeFile(path, JSON.stringify(state));
  const report = JSON.parse((await status()).stdout);
  assert.equal(report.processedDataFreshness, 'behind');
  assert.ok(report.closedBarsPending > 0);
  assert.equal(report.lastProcessedBarAgeMs, null);
  for (const invalid of [{ ...state, symbol: 'BTCUSDT' }, { ...state, interval: '15' },
    { ...state, lastTime: state.startedAt }, createForward({ startedAt: Date.now() + 3600000 })]) {
    await writeFile(path, JSON.stringify(invalid));
    await assert.rejects(status(), { code: 1 });
  }
});

test('Linux runner rejects future checkpoints without rewriting them', { skip: process.platform !== 'linux' }, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-future-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const saved = JSON.stringify(createForward({ startedAt: Date.now() + 3600000 }));
  await writeFile(path, saved);
  await assert.rejects(exec(process.execPath, ['scripts/paper-forward.mjs', '--once', path]), error => error.code === 1 && /будущие временные отметки/.test(error.stderr));
  assert.equal(await readFile(path, 'utf8'), saved);
});

test('ETH50 CLI rejects a different initial balance without rewriting state', { skip: process.platform !== 'linux' }, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-balance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const saved = JSON.stringify(createForward({ startedAt: Date.now(), config: { balance: 10000 } }));
  await writeFile(path, saved);
  for (const args of [['scripts/paper-forward.mjs', '--once', path], ['scripts/paper-status.mjs', path]]) {
    await assert.rejects(exec(process.execPath, args), error => error.code === 1 && /50 USDT/.test(error.stderr));
    assert.equal(await readFile(path, 'utf8'), saved);
  }
});

 test('Linux status rejects symlinks and FIFOs without blocking', { skip: process.platform !== 'linux' }, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-special-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const saved = JSON.stringify(createForward({ startedAt: Date.now() }));
  await writeFile(path, saved);
  const link = join(dir, 'link');
  const fifo = join(dir, 'fifo');
  await symlink(path, link);
  await exec('mkfifo', [fifo]);
  for (const invalid of [link, fifo, dir]) {
    await assert.rejects(exec(process.execPath, ['scripts/paper-status.mjs', invalid], { timeout: 3000 }), { code: 1 });
  }
  assert.equal(await readFile(path, 'utf8'), saved);
});

 test('Linux runner rejects special lock paths without creating state', { skip: process.platform !== 'linux' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const lock = path + '.lock';
  await exec('mkfifo', [lock]);
  const run = () => exec(process.execPath, ['scripts/paper-forward.mjs', '--once', path], { timeout: 3000 });
  await assert.rejects(run(), { code: 1 });
  await assert.rejects(stat(path), { code: 'ENOENT' });
  await rm(lock);
  await symlink(join(dir, 'missing'), lock);
  await assert.rejects(run(), { code: 1 });
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('private runner status distinguishes a stale heartbeat, a failure and an optional invalid sidecar', async t=>{
  const {createForward}=await import('../trading/forward.mjs');
  const dir=await mkdtemp(join(tmpdir(),'paper-health-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'paper.json');
  const healthPath=path+'.health.json';
  await writeFile(path,JSON.stringify(createForward({startedAt:Date.now()-60000})));
  const report=async()=>JSON.parse((await exec(process.execPath,['scripts/paper-status.mjs',path])).stdout);
  assert.equal((await report()).runnerHealth.status,'unavailable');
  const now=Date.now()-1000;
  const health={version:1,phase:'poll_failed',startedAt:now-600000,updatedAt:now,lastFailureAt:now,
    lastRestSuccessAt:now-60000,lastCycleSuccessAt:now-60000,streamReady:true,
    failures:2,consecutiveFailures:1,processed:1,blocked:1,lastCycleOutcome:'processed_bars',
    privatePayload:'never returned'};
  await writeFile(healthPath,JSON.stringify(health));
  const failed=(await report()).runnerHealth;
  assert.equal(failed.status,'poll_failed');
  assert.equal(failed.failures,2);
  assert.equal(failed.lastCycleOutcome,'processed_bars');
  assert.ok(!('privatePayload' in failed));
  await writeFile(healthPath,JSON.stringify({...health,phase:'running',updatedAt:now-240000,
    lastCycleSuccessAt:now-240000,lastRestSuccessAt:now-240000,lastFailureAt:null}));
  const stale=(await report()).runnerHealth;
  assert.equal(stale.status,'stale');
  assert.equal(stale.streamReadyAtLastUpdate,false);
  await rm(healthPath);
  await symlink(path,healthPath);
  assert.equal((await report()).runnerHealth.status,'invalid');
  assert.equal((await report()).cash,50);
});

test('private health check reports only monitoring fields and distinguishes unhealthy from unreadable state', { skip: process.platform !== 'linux' }, async t => {
  const { acquirePaperLock } = await import('../scripts/paper-lock.mjs');
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-monitor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const run = () => exec(process.execPath, ['scripts/paper-status.mjs', '--check', path]);
  const now = Date.now() - 1000;
  const recent = JSON.stringify(createForward({ startedAt: now }));
  const healthPath = path + '.health.json';
  const health = {
    version: 1, phase: 'running', startedAt: now, updatedAt: now, streamReady: true,
    lastCycleSuccessAt: now, lastRestSuccessAt: null, lastFailureAt: null,
    lastCycleOutcome: 'no_closed_bars', failures: 0, consecutiveFailures: 0, processed: 0, blocked: 0,
  };
  const publish = (changes = {}) => writeFile(healthPath, JSON.stringify({ ...health, ...changes }));
  const expectIssues = issues => assert.rejects(run(), error => {
    assert.equal(error.code, 2);
    const report = JSON.parse(error.stdout);
    assert.equal(report.healthy, false);
    assert.deepEqual(report.issues, issues);
    return true;
  });

  await assert.rejects(run(), { code: 1 });
  await writeFile(path, recent);
  await expectIssues(['unavailable']);
  await publish();
  await expectIssues(['runner_lock_released']);
  const lock = await acquirePaperLock(path);
  t.after(() => lock.close());
  assert.deepEqual(JSON.parse((await run()).stdout), {
    healthy: true, issues: [], runnerStatus: 'running', closedBarsPending: 0,
    runnerStartedAt: new Date(now).toISOString(),
  });
  await publish({ entryFeedStatus: 'book_stale' });
  assert.equal(JSON.parse((await run()).stdout).entryFeedStatus, 'book_stale');
  await publish({ entryFeedStatus: 'unexpected private value' });
  assert.ok(!('entryFeedStatus' in JSON.parse((await run()).stdout)));
  await publish({ streamReady: false });
  await expectIssues(['stream_not_ready']);
  await publish({ phase: 'poll_failed' });
  await expectIssues(['poll_failed']);
  await publish({ phase: 'stopped' });
  await expectIssues(['stopped']);
  const retryAt = now + 240_000;
  await publish({ phase: 'rate_limited', retryAt });
  await assert.rejects(run(), error => {
    assert.equal(error.code, 2);
    const report = JSON.parse(error.stdout);
    assert.deepEqual(report.issues, ['rate_limited']);
    assert.equal(report.retryAt, new Date(retryAt).toISOString());
    return true;
  });
  const old = now - 240_000;
  await publish({ phase: 'rate_limited', retryAt, startedAt: old,
    updatedAt: old, lastCycleSuccessAt: old });
  await expectIssues(['stale']);

  await publish();
  const overdue = JSON.stringify(createForward({ startedAt: now - 3_600_000 }));
  await writeFile(path, overdue);
  await expectIssues(['bars_overdue']);
  assert.equal(await readFile(path, 'utf8'), overdue);
  await lock.close();
  await writeFile(path, recent);
  await expectIssues(['runner_lock_released']);
  await rm(path + '.lock');
  await symlink(path, path + '.lock');
  await expectIssues(['runner_lock_unavailable']);
});

test('ETH50 runner and status reject a duplicated trade without rewriting the checkpoint', {
  skip: process.platform !== 'linux',
}, async t => {
  const { advanceForward, createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-duplicate-trade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const interval = 300_000;
  const cutoff = Math.floor(Date.now() / interval) * interval;
  const firstBar = cutoff - 2 * interval;
  const rows = Array.from({ length: 302 }, (_, i) => {
    const open = 100 + i;
    const low = i === 300 ? 1 : open - 1;
    return [firstBar + (i - 300) * interval, open, open + 1.5, low, open + 1, 10];
  });
  const state = advanceForward(createForward({ startedAt: firstBar - 1 }), rows, cutoff);
  const [trade] = state.checkpoint.journal;
  assert.ok(trade);
  await writeFile(path, JSON.stringify(state));
  await exec(process.execPath, ['scripts/paper-status.mjs', path]);

  state.checkpoint.journal.push({ ...trade });
  state.checkpoint.wins += Number(trade.pnl > 0);
  const corrupt = JSON.stringify(state);
  await writeFile(path, corrupt);
  for (const command of ['paper-status.mjs --check', 'paper-forward.mjs --once']) {
    const [script, flag] = command.split(' ');
    await assert.rejects(exec(process.execPath, ['scripts/' + script, flag, path]),
      error => error.code === 1 && /Журнал содержит/.test(error.stderr));
  }
  assert.equal(await readFile(path, 'utf8'), corrupt);
});

test('SIGTERM cancels a pending ETH50 REST request without counting it as a poll failure', {
  skip: process.platform !== 'linux',
  timeout: 5000,
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-shutdown-'));
  const path = join(dir, 'paper.json');
  const preload = join(dir, 'pending-fetch.mjs');
  const saved = JSON.stringify(createForward({ startedAt: Date.now() - 3_600_000 }));
  await writeFile(path, saved);
  await writeFile(preload, `
    globalThis.WebSocket = class extends EventTarget { close() {} };
    globalThis.fetch = (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      console.log('pending REST request');
    });
  `);
  const child = spawn(process.execPath, ['--import', preload, 'scripts/paper-forward.mjs', path], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let stdout = '';
  let stoppedDuringRequest = false;
  for await (const chunk of child.stdout) {
    stdout += chunk;
    if (stdout.includes('pending REST request')) {
      stoppedDuringRequest = child.kill('SIGTERM');
      stdout = '';
    }
  }
  assert.ok(stoppedDuringRequest, stderr);
  assert.deepEqual(await closed, [0, null], stderr);
  const health = JSON.parse(await readFile(path + '.health.json', 'utf8'));
  assert.equal(health.phase, 'stopped');
  assert.equal(health.failures, 0);
  assert.equal(health.lastRestSuccessAt, null);
  assert.equal(await readFile(path, 'utf8'), saved);
  await exec('flock', ['-n', path + '.lock', 'true']);
});

test('ETH50 reports saved pages after a later fetch fails and resumes from that checkpoint', {
  skip: process.platform !== 'linux',
  timeout: 8000,
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-partial-poll-'));
  const path = join(dir, 'paper.json');
  const preload = join(dir, 'paged-fetch.mjs');
  const interval = 300_000;
  const now = Math.floor(Date.now() / interval) * interval + 1000;
  const firstBar = now - 1000 - 705 * interval;
  const firstUnprocessed = firstBar + 700 * interval;
  await writeFile(path, JSON.stringify(createForward({ startedAt: firstBar - 1 })));
  await writeFile(preload, `
    Date.now = () => ${now};
    globalThis.WebSocket = class extends EventTarget { close() {} };
    let requests = 0;
    globalThis.fetch = async url => {
      const first = Number(url.searchParams.get('start'));
      const last = Number(url.searchParams.get('end'));
      const failSecond = process.env.PAPER_TEST_FAIL_SECOND === '1';
      const index = requests++;
      if (first !== (!failSecond || index === 1 ? ${firstUnprocessed} : ${firstBar}) - 300 * ${interval}) {
        throw new Error('unexpected request cursor');
      }
      if (failSecond && index === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
      const list = Array.from({ length: 1 + (last - first) / ${interval} }, (_, i) =>
        [String(last - i * ${interval}), '100', '101', '99', '100', '10']);
      return Response.json({ retCode: 0, time: Date.now(), result: { symbol: 'ETHUSDT', category: 'spot', list } });
    };
  `);
  const args = ['--import', preload, 'scripts/paper-forward.mjs'];
  const child = spawn(process.execPath, [...args, path], {
    env: { ...process.env, PAPER_TEST_FAIL_SECOND: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  let stderr = '';
  let failedStatus;
  for await (const chunk of child.stderr) {
    stderr += chunk;
    if (!failedStatus && stderr.includes('HTTP 503')) {
      failedStatus = JSON.parse(await readFile(path + '.health.json', 'utf8'));
      child.kill('SIGTERM');
    }
  }
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(failedStatus?.phase, 'poll_failed', stderr);
  assert.equal(failedStatus.processed, 700);
  assert.equal(failedStatus.blocked, 700);
  assert.equal(failedStatus.lastCycleSuccessAt, null);
  const partial = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(partial.lastTime, firstUnprocessed - interval);

  const { stdout } = await exec(process.execPath, [...args, '--once', path], {
    env: { ...process.env, PAPER_TEST_FAIL_SECOND: '0' },
  });
  assert.match(stdout, /Свечей обработано: 5;/);
  const restored = await readFile(path, 'utf8');
  assert.equal(JSON.parse(restored).lastTime, now - 1000 - interval);
  assert.deepEqual(JSON.parse(restored).checkpoint.journal, []);
  await exec(process.execPath, [...args, '--once', path]);
  assert.equal(await readFile(path, 'utf8'), restored);
});

test('ETH50 respects Bybit retry delays and resumes polling after the limit clears', {
  skip: process.platform !== 'linux',
  timeout: 8000,
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-rate-limit-'));
  const path = join(dir, 'paper.json');
  const preload = join(dir, 'rate-limited-fetch.mjs');
  const now = Math.floor(Date.now() / 300_000) * 300_000;
  await writeFile(path, JSON.stringify(createForward({ startedAt: now - 900_000 - 1 })));
  await writeFile(preload, `
    import timers from 'node:timers/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { readFileSync } from 'node:fs';
    let clock = ${now};
    Date.now = () => clock;
    globalThis.WebSocket = class extends EventTarget { close() {} };
    const delay = timers.setTimeout;
    let attempts = 0;
    timers.setTimeout = (ms, value, options) => {
      const health = JSON.parse(readFileSync(process.argv[2] + '.health.json', 'utf8'));
      console.log('scheduled wait ' + JSON.stringify({
        attempts, ms, phase: health.phase, updatedAt: health.updatedAt, retryAt: health.retryAt,
      }));
      if (attempts === 4) return delay(ms, value, options);
      clock += ms;
      return delay(0, value, options);
    };
    syncBuiltinESMExports();
    globalThis.fetch = async url => {
      switch (++attempts) {
        case 1: return new Response(null, { status: 429, headers: { 'Retry-After': '300' } });
        case 2: return new Response(null, { status: 429, headers: {
          'Retry-After': new Date(Date.now() + 360000).toUTCString(),
        } });
        case 3: return Response.json({ retCode: 10006 });
      }
      const first = Number(url.searchParams.get('start'));
      const last = Number(url.searchParams.get('end'));
      const list = Array.from({ length: 1 + (last - first) / 300000 }, (_, i) =>
        [String(last - i * 300000), '100', '101', '99', '100', '10']);
      return Response.json({ retCode: 0, time: Date.now(), result: { symbol: 'ETHUSDT', category: 'spot', list } });
    };
  `);
  const child = spawn(process.execPath, ['--import', preload, 'scripts/paper-forward.mjs', path], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let stdout = '';
  for await (const chunk of child.stdout) {
    stdout += chunk;
    if (stdout.includes('scheduled wait {"attempts":4,')) child.kill('SIGTERM');
  }
  assert.deepEqual(await closed, [0, null], stderr);
  const waits = stdout.split('\n').filter(line => line.startsWith('scheduled wait '))
    .map(line => JSON.parse(line.slice('scheduled wait '.length)));
  let expectedAt = now;
  for (const [index, duration] of [300_000, 360_000, 480_000].entries()) {
    const samples = waits.filter(wait => wait.attempts === index + 1);
    assert.equal(samples.reduce((sum, sample) => sum + sample.ms, 0), duration);
    const retryAt = expectedAt + duration;
    for (const sample of samples) {
      assert.equal(sample.phase, 'rate_limited');
      assert.equal(sample.updatedAt, expectedAt);
      assert.equal(sample.retryAt, retryAt);
      assert.ok(sample.ms <= 60_000);
      expectedAt += sample.ms;
    }
  }
  assert.deepEqual(waits.at(-1), {
    attempts: 4, ms: 60_000, phase: 'running', updatedAt: expectedAt, retryAt: null,
  });
  const health = JSON.parse(await readFile(path + '.health.json', 'utf8'));
  assert.equal(health.phase, 'stopped');
  assert.equal(health.failures, 3);
  assert.equal(health.consecutiveFailures, 0);
  assert.equal(health.processed, 6);
  assert.equal(health.blocked, 6);
  assert.equal(health.retryAt, null);
});

test('ETH50 checkpoint comparison detects rollback, rewritten history and retroactive trades', async t => {
  const { advanceForward, createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-compare-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const beforePath = join(dir, 'before.json');
  const afterPath = join(dir, 'after.json');
  const interval = 300_000;
  const cutoff = Math.floor(Date.now() / interval) * interval;
  const firstBar = cutoff - 18 * interval;
  const rows = Array.from({ length: 318 }, (_, i) =>
    [firstBar + (i - 300) * interval, 100 + i, 101.5 + i, 99 + i, 101 + i, 10]);
  const initial = createForward({ startedAt: firstBar - 1, config: { balance: 50, fee: 0, slippage: 0 } });
  const before = advanceForward(initial, rows, cutoff - 8 * interval);
  const after = advanceForward(before, rows, cutoff);
  assert.ok(before.checkpoint.journal.length > 0);
  assert.ok(after.checkpoint.journal.length > before.checkpoint.journal.length);
  const compare = async (left, right, ...options) => {
    await writeFile(beforePath, JSON.stringify(left));
    await writeFile(afterPath, JSON.stringify(right));
    return exec(process.execPath, ['scripts/paper-status.mjs', '--compare', beforePath, afterPath, ...options]);
  };
  const expectedIssues = async (left, right, issues) => {
    await assert.rejects(compare(left, right), error => {
      assert.equal(error.code, 2);
      assert.deepEqual(JSON.parse(error.stdout).issues, issues);
      return true;
    });
  };

  const match = JSON.parse((await compare(before, after)).stdout);
  assert.deepEqual(match, { ok: true, issues: [], barsAdvanced: 8,
    tradesAdded: after.checkpoint.journal.length - before.checkpoint.journal.length });
  assert.equal(await readFile(afterPath, 'utf8'), JSON.stringify(after));
  assert.deepEqual(JSON.parse((await compare(before, before)).stdout), {
    ok: true, issues: [], barsAdvanced: 0, tradesAdded: 0,
  });
  const editedCash = structuredClone(before);
  editedCash.checkpoint.cash += 1;
  await expectedIssues(before, editedCash, ['checkpoint_changed_without_new_bars']);
  const withHalt = structuredClone(before);
  withHalt.checkpoint.limits.killSwitch = true;
  assert.equal(JSON.parse((await compare(before, withHalt)).stdout).ok, true);
  await expectedIssues(withHalt, before, ['checkpoint_changed_without_new_bars']);
  await assert.rejects(compare(before, before, '--require-backfill'), error => {
    assert.equal(error.code, 2);
    assert.deepEqual(JSON.parse(error.stdout).issues, ['backfill_not_observed']);
    return true;
  });
  assert.equal(JSON.parse((await compare(before, after, '--require-backfill')).stdout).barsAdvanced, 8);
  await expectedIssues(after, before, ['cursor_rollback', 'journal_changed']);
  const edited = structuredClone(after);
  edited.checkpoint.journal[0].reason = 'edited';
  await expectedIssues(before, edited, ['journal_changed']);
  await expectedIssues(before, { ...after, config: { ...after.config, fee: 0.001 } }, ['session_mismatch']);
  const omitted = structuredClone(before);
  omitted.checkpoint.journal = [];
  omitted.checkpoint.wins = 0;
  await expectedIssues(omitted, after, ['retroactive_trade']);
  await assert.rejects(compare(before, { ...after, lastTime: cutoff }), { code: 1 });
});

test('ETH50 refuses to initialize when only the old runner status remains', {
  skip: process.platform !== 'linux',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-missing-checkpoint-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const healthPath = path + '.health.json';
  const savedHealth = JSON.stringify({ version: 1, phase: 'stopped' });
  await writeFile(healthPath, savedHealth);
  for (const flags of [[], ['--once']]) {
    await assert.rejects(exec(process.execPath, ['scripts/paper-forward.mjs', ...flags, path]), error =>
      error.code === 1 && /статус указывает на прежнюю сессию/.test(error.stderr));
    await assert.rejects(stat(path), { code: 'ENOENT' });
    assert.equal(await readFile(healthPath, 'utf8'), savedHealth);
    await exec('flock', ['-n', path + '.lock', 'true']);
  }
  await rm(healthPath);
  await exec(process.execPath, ['scripts/paper-forward.mjs', '--once', path]);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).config.balance, 50);
});

test('ETH50 reports missing storage during polling without resetting the session', {
  skip: process.platform !== 'linux',
  timeout: 5000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-storage-loss-'));
  const path = join(dir, 'paper.json');
  const preload = join(dir, 'lose-state.mjs');
  await writeFile(preload, `
    import timers from 'node:timers/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { rename } from 'node:fs/promises';
    globalThis.WebSocket = class extends EventTarget { close() {} };
    const delay = timers.setTimeout;
    let removed = false;
    timers.setTimeout = async (ms, value, options) => {
      if (!removed) {
        const path = process.argv[2];
        await rename(path, path + '.backup');
        removed = true;
        return;
      }
      return delay(ms, value, options);
    };
    syncBuiltinESMExports();
  `);
  const child = spawn(process.execPath, ['--import', preload, 'scripts/paper-forward.mjs', path], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  let stderr = '';
  let health;
  for await (const chunk of child.stderr) {
    stderr += chunk;
    if (!health && stderr.includes('Контрольная точка пропала')) {
      health = JSON.parse(await readFile(path + '.health.json', 'utf8'));
      child.kill('SIGTERM');
    }
  }
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(health?.phase, 'poll_failed', stderr);
  assert.equal(health.failures, 1);
  await assert.rejects(stat(path), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(path + '.backup', 'utf8')).config.balance, 50);
});

test('ETH50 snapshots validate the checkpoint and publish a private copy without replacing files', {
  skip: process.platform !== 'linux',
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'paper.json');
  const target = join(dir, 'copy.json');
  const snapshot = () => exec(process.execPath, ['scripts/paper-status.mjs', '--snapshot', path, target]);
  await writeFile(path, 'invalid');
  await assert.rejects(snapshot(), { code: 1 });
  assert.deepEqual(await readdir(dir), ['paper.json']);

  const state = createForward({ startedAt: Date.now() - 3_600_000 });
  await writeFile(path, JSON.stringify(state));
  await symlink(path, target);
  await assert.rejects(snapshot(), { code: 1 });
  assert.equal(await readFile(path, 'utf8'), JSON.stringify(state));
  await rm(target);

  const attempts = await Promise.allSettled([snapshot(), snapshot()]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 1);
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), state);
  assert.deepEqual((await readdir(dir)).sort(), ['copy.json', 'paper.json']);
});

test('ETH50 restores a missing checkpoint under the runner lock and preserves existing files', {
  skip: process.platform !== 'linux',
  timeout: 5000,
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-restore-'));
  const path = join(dir, 'paper.json');
  const backup = join(dir, 'backup.json');
  const state = createForward({ startedAt: Date.now() - 3_600_000 });
  await writeFile(backup, JSON.stringify(state));
  await writeFile(path + '.health.json', '{}');
  const holder = spawn('flock', ['-n', '-F', path + '.lock', process.execPath, '-e',
    'console.log("locked"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(holder, 'close');
  t.after(async () => {
    holder.kill('SIGKILL');
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  const [message] = await once(holder.stdout, 'data');
  assert.match(String(message), /locked/);
  const restore = () => exec(process.execPath, ['scripts/paper-status.mjs', '--restore', backup, path]);
  await assert.rejects(restore(), error => error.code === 1 && /уже используется/.test(error.stderr));
  await assert.rejects(stat(path), { code: 'ENOENT' });

  holder.kill('SIGTERM');
  await closed;
  await restore();
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), state);
  assert.equal(await readFile(path + '.health.json', 'utf8'), '{}');

  await writeFile(backup, JSON.stringify(createForward({ startedAt: state.startedAt - 1 })));
  await assert.rejects(restore(), { code: 1 });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), state);
  await exec('flock', ['-n', path + '.lock', 'true']);
});

test('runner restarts after REST failure and persists a protective exit exactly once', { skip: process.platform !== 'linux' }, async t => {
  const { advanceForward, createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const preload = join(dir, 'market.mjs');
  const duration = 300000;
  const rows = Array.from({ length: 403 }, (_, index) =>
    [index * duration, 100 + index, 101.5 + index, 99 + index, 101 + index, 10]);
  const initial = createForward({ startedAt: 400 * duration + 1, config: { balance: 50, fee: 0, slippage: 0 } });
  const checkpoint = advanceForward(initial, rows, 402 * duration);
  const gap = checkpoint.checkpoint.position.stop * 0.9;
  rows[402] = [402 * duration, gap, gap, gap, gap, 10];
  checkpoint.continuousObservation = {
    runId: 'earlier-run', gateSince: 401 * duration, firstOpen: 401 * duration, lastOpen: 401 * duration,
  };
  const saved = JSON.stringify(checkpoint);
  await writeFile(path, saved);

  const run = async mode => {
    const list = rows.slice(102).filter(([time]) => mode !== 'incomplete' || time !== 200 * duration)
      .reverse().map(row => row.map(String));
    await writeFile(preload, `
      Date.now = () => ${403 * duration + 1000};
      let attempts = 0;
      globalThis.fetch = async url => {
        attempts++;
        if (${JSON.stringify(mode)} === 'failure') {
          console.error('mock attempt ' + attempts);
          return new Response(null, {status:503});
        }
        if (${JSON.stringify(mode)} === 'retry-later') return new Response(null, {status:503,headers:{'retry-after':'90'}});
        if (${JSON.stringify(mode)} === 'no-request') throw new Error('Unexpected candle request');
        if (url.searchParams.get('start') !== '${102 * duration}' || url.searchParams.get('end') !== '${402 * duration}') {
          throw new Error('Unexpected recovery range');
        }
        if (${JSON.stringify(mode)} === 'recovery' && attempts === 1) return new Response(null, {status:503});
        if (${JSON.stringify(mode)} === 'recovery' && attempts !== 2) throw new Error('Unexpected recovery attempt');
        return Response.json({retCode:0,time:Date.now(),result:{symbol:'ETHUSDT',category:'spot',list:${JSON.stringify(list)}}});
      };
    `);
    return exec(process.execPath, ['--import', preload, 'scripts/paper-forward.mjs', '--once', path]);
  };

  await assert.rejects(run('failure'), error => error.code === 1 && /HTTP 503/.test(error.stderr) &&
    /mock attempt 2/.test(error.stderr) && !/mock attempt 3/.test(error.stderr));
  assert.equal(await readFile(path, 'utf8'), saved);
  await assert.rejects(run('retry-later'), error => error.code === 1 && /HTTP 503/.test(error.stderr) &&
    !/повтор запроса/.test(error.stderr));
  assert.equal(await readFile(path, 'utf8'), saved);
  await assert.rejects(run('incomplete'), error => error.code === 1 && /непрерывная история/.test(error.stderr));
  assert.equal(await readFile(path, 'utf8'), saved);
  await run('recovery');
  const persisted = await readFile(path, 'utf8');
  const recovered = JSON.parse(persisted);
  assert.equal(recovered.lastTime, 402 * duration);
  assert.equal(Object.hasOwn(recovered, 'continuousObservation'), false);
  assert.equal(recovered.checkpoint.position, null);
  assert.equal(recovered.checkpoint.journal.length, 1);
  assert.equal(recovered.checkpoint.journal[0].reason, 'Стоп с гэпом');
  await run('no-request');
  assert.equal(await readFile(path, 'utf8'), persisted);
  const csv = () => exec(process.execPath, ['scripts/paper-status.mjs', '--journal-csv', path]);
  const trade = recovered.checkpoint.journal[0];
  const row = ['ETHUSDT', 'long', new Date(trade.entryTime).toISOString(), new Date(trade.exitTime).toISOString(),
    trade.entry, trade.exitPrice, trade.qty, trade.pnl, trade.reason].join(',');
  assert.equal((await csv()).stdout.split('\r\n')[1], row);
  const status = async () => JSON.parse((await exec(process.execPath, ['scripts/paper-status.mjs', path])).stdout);
  const resumedStatus = await status();
  assert.equal(resumedStatus.observedTradePerformance, null);
  assert.deepEqual(resumedStatus.lastEntryObservation, {
    from: new Date(402 * duration).toISOString(),
    through: new Date(403 * duration).toISOString(),
    blockedBars: 1,
    source: 'rest_only',
    decisions: {marketDataBlocked:1,accountBlocked:0,noSignal:0,invalidOrder:0,approvalRejected:0,entered:0},
  });
  recovered.continuousObservation = {
    runId: 'continued-run', gateSince: trade.entryTime, firstOpen: trade.entryTime, lastOpen: trade.exitTime,
  };
  await writeFile(path, JSON.stringify(recovered));
  const observed = await status();
  assert.equal(observed.observedTradePerformance.closedTrades, 1);
  assert.equal(observed.observedTradePerformance.netProfit, trade.pnl);
  recovered.continuousObservation.firstOpen = trade.exitTime;
  await writeFile(path, JSON.stringify(recovered));
  const crossing = await status();
  assert.equal(crossing.observedTradePerformance.closedTrades, 0);
  assert.equal(crossing.observedTradePerformance.expectancy, null);
  assert.equal(crossing.realizedTradeMetrics.netProfit, trade.pnl);
  trade.reason = '=TEXT(1,"x")';
  await writeFile(path, JSON.stringify(recovered));
  assert.ok((await csv()).stdout.includes(`,"'=TEXT(1,""x"")"\r\n`));
});

test('SIGTERM cancels an in-flight candle request without changing the checkpoint', {
  skip: process.platform !== 'linux', timeout: 5000,
}, async t => {
  const { createForward } = await import('../trading/forward.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'paper-shutdown-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  const preload = join(dir, 'market.mjs');
  const saved = JSON.stringify(createForward({ startedAt: Date.now() - 3_600_000 }));
  await writeFile(path, saved);
  await writeFile(preload, `
    globalThis.fetch = (_, { signal }) => new Promise((resolve, reject) => {
      const request = setInterval(() => {}, 1000);
      signal.addEventListener('abort', () => { clearInterval(request); reject(signal.reason); }, { once: true });
      process.send('request-started');
    });
  `);
  const runner = fork('scripts/paper-forward.mjs', ['--once', path], { execArgv: ['--import', preload], silent: true });
  t.after(() => { if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL'); });
  const exited = once(runner, 'exit');
  const [message] = await once(runner, 'message', { signal: t.signal });
  assert.equal(message, 'request-started');
  runner.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
  assert.equal(await readFile(path, 'utf8'), saved);
});

test('a REST retry preserves continuous live observation only when it succeeds', { skip: process.platform !== 'linux' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'paper-observed-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const preload = join(dir, 'market-clock.mjs');
  await writeFile(preload, `
    import timers from 'node:timers/promises';
    import {syncBuiltinESMExports} from 'node:module';
    import assert from 'node:assert/strict';
    const duration=300000, start=400*duration, next=403*duration;
    const end=start+(Number(process.env.PAPER_MOCK_WATCHED_BARS)+1)*duration;
    let now=start,socket,sequence=0,attempt=0;
    Date.now=()=>now;
    globalThis.WebSocket=class {
     constructor(){socket=this;this.readyState=1;queueMicrotask(()=>this.onopen());}
     send(raw){if(JSON.parse(raw).op==='subscribe')this.receive({op:'subscribe',success:true});}
     receive(msg){this.onmessage({data:JSON.stringify(msg)});}
     close(){}
    };
    function publish(){
     const t=Math.floor(now/duration)*duration,u=++sequence;
     socket.receive({topic:'orderbook.50.ETHUSDT',ts:now,type:'snapshot',data:{s:'ETHUSDT',u,seq:u,b:[['99','1']],a:[['101','1']]}});
     socket.receive({topic:'kline.5.ETHUSDT',ts:now,type:'snapshot',data:[{interval:'5',confirm:false,start:t,end:t+duration-1,open:'100',high:'101',low:'99',close:'100',volume:'1',turnover:'100'}]});
     socket.receive({topic:'publicTrade.ETHUSDT',ts:now,type:'snapshot',data:[{s:'ETHUSDT',i:String(u),S:'Buy',T:now,v:'1',p:'100'}]});
    }
    timers.setTimeout=async(ms)=>{
     const deadline=now+ms;
     while(now<deadline){now=Math.min(now+4000,deadline);publish();}
     if(ms===60000&&now>=end+120000)process.emit('SIGTERM');
    };
    syncBuiltinESMExports();
    globalThis.fetch=async url=>{
     assert.equal(url.origin,'https://api.bybit.com');
     const first=Number(url.searchParams.get('start')),last=Number(url.searchParams.get('end'));
     if(last===402*duration&&++attempt<=Number(process.env.PAPER_MOCK_FAILURES))return new Response(null,{status:503});
     const list=Array.from({length:(last-first)/duration+1},(_,i)=>[last-i*duration,100,101,99,100,1].map(String));
     return Response.json({retCode:0,time:now,result:{symbol:'ETHUSDT',category:'spot',list}});
    };
  `);
  const run = async (failures, watchedBars = 2) => {
    const path = join(dir, `paper-${failures}-${watchedBars}.json`);
    await exec(process.execPath, ['--import', preload, 'scripts/paper-forward.mjs', path], {
      env: {
        ...process.env, PAPER_MOCK_FAILURES: String(failures), PAPER_MOCK_WATCHED_BARS: String(watchedBars),
      },
      timeout: 30_000,
    });
    return JSON.parse(await readFile(path, 'utf8'));
  };
  const { continuousObservation: base, ...baseState } = await run(0);
  const { continuousObservation: recovered, ...recoveredState } = await run(1);
  assert.deepEqual(recoveredState, baseState);
  assert.equal(recovered.firstOpen, base.firstOpen);
  assert.equal(recovered.lastOpen, base.lastOpen);
  assert.equal(recovered.lastOpen - recovered.firstOpen + 300_000, 600_000);
  const exhausted = await run(2);
  assert.equal(exhausted.continuousObservation, undefined);
  assert.equal(exhausted.lastEntryObservation.source, 'unconfirmed');
  assert.equal(exhausted.lastEntryObservation.blocked, 1);
  const complete = await run(1, 864);
  const durationMs = complete.continuousObservation.lastOpen - complete.continuousObservation.firstOpen + 300_000;
  assert.equal(durationMs, 72 * 3_600_000);
  const { stdout } = await exec(process.execPath, [
    'scripts/paper-status.mjs', '--watch-archive', join(dir, 'paper-1-864.json'), join(dir, 'archives'),
  ], {timeout:3000});
  const { stdout: verified } = await exec(process.execPath, [
    'scripts/paper-status.mjs', '--verify-archive', stdout.trim(),
  ]);
  assert.equal(JSON.parse(verified).observation.durationMs, durationMs);
});
