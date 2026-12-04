import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';

const start = '2025-01-01T00:00:00Z';
const end = '2025-01-01T00:07:00Z';
const record = (minute, payload) => JSON.stringify({
  __REALTIME_TIMESTAMP: String((Date.parse(start) + minute * 60_000) * 1000),
  MESSAGE: typeof payload === 'string' ? payload : JSON.stringify(payload),
});
const run = (input, ...args) => spawnSync(process.execPath, [
  'scripts/paper-health-report.mjs', ...(args.length ? args : [start, end]),
], { input, encoding: 'utf8' });

test('private journal report distinguishes failures, downtime and missing samples', () => {
  const ok = { healthy: true, issues: [], runnerStatus: 'running' };
  const failed = { healthy: false, issues: ['poll_failed', 'runner_lock_released'] };
  const warming = { ...ok, entryFeedStatus: 'warming_up' };
  const result = run([
    record(-1, ok), record(0, ok), record(1, failed), record(1, warming), record(1, warming), record(1, failed),
    record(3, 'Private checkpoint path'), record(4, { healthy: false, issues: ['rate_limited', 'stopped', 'private'] }),
    record(5, { ...ok, entryFeedStatus: 'ready' }), record(7, ok), 'corrupt input',
  ].join('\n'));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    from: start, to: end, expectedMinutes: 7, healthyMinutes: 2, unhealthyMinutes: 3,
    missingMinutes: 2, runnerRunsObserved: 0, runnerStartsInWindow: 0, longestWithoutHealthyMinutes: 4, unreadableRecords: 1,
    firstHealthyMinute: '2025-01-01T00:00:00.000Z',
    lastHealthyMinute: '2025-01-01T00:05:00.000Z',
    interruptionCount: 2,
    longestInterruptions: [
      { from: '2025-01-01T00:01:00.000Z', to: '2025-01-01T00:05:00.000Z',
        minutes: 4, missingMinutes: 1, unhealthyMinutes: 3,
        issueMinutes: { poll_failed: 1, runner_lock_released: 1, invalid_sample: 2, rate_limited: 1, stopped: 1 } },
      { from: '2025-01-01T00:06:00.000Z', to: '2025-01-01T00:07:00.000Z',
        minutes: 1, missingMinutes: 1, unhealthyMinutes: 0, issueMinutes: {} },
    ],
    issueMinutes: { poll_failed: 1, runner_lock_released: 1, invalid_sample: 2, rate_limited: 1, stopped: 1 },
    entryFeedMinutes: { warming_up: 1, ready: 1 },
  });
  assert.doesNotMatch(result.stdout, /private/i);
});

test('private journal report identifies an empty window and rejects invalid periods', () => {
  const report = JSON.parse(run('').stdout);
  assert.equal(report.missingMinutes, 7);
  assert.equal(report.firstHealthyMinute, null);
  assert.equal(report.lastHealthyMinute, null);
  assert.deepEqual(report.longestInterruptions, [
    { from: '2025-01-01T00:00:00.000Z', to: '2025-01-01T00:07:00.000Z', minutes: 7,
      missingMinutes: 7, unhealthyMinutes: 0, issueMinutes: {} },
  ]);
  for (const args of [[end, start], ['2025-02-31T00:00:00Z', end],
    [start, '2025-03-01T00:00:00Z'], [start, '2025-01-01T00:07:01Z']]) {
    assert.equal(run('', ...args).status, 1);
  }
});

test('private journal report counts observed runner starts without reusing stale or future timestamps', () => {
  const running = runnerStartedAt => ({ healthy: true, issues: [], runnerStatus: 'running', runnerStartedAt });
  const earlier = '2024-12-31T23:59:30.000Z';
  const restarted = '2025-01-01T00:02:30.000Z';
  const stopped = { healthy: false, issues: ['stale'], runnerStatus: 'stale',
    runnerStartedAt: '2025-01-01T00:01:00.000Z' };
  const result = run([
    record(0, running(earlier)), record(1, running(earlier)), record(2, stopped),
    record(3, { healthy: false, issues: ['starting'], runnerStatus: 'starting', runnerStartedAt: restarted }),
    record(4, running(restarted)), record(5, running('2025-01-01T00:06:00.000Z')),
    record(7, running('2025-01-01T00:07:00.000Z')),
  ].join('\n'));
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.runnerRunsObserved, 2);
  assert.equal(report.runnerStartsInWindow, 1);
  assert.equal(report.issueMinutes.starting, 1);
  assert.equal(report.issueMinutes.stale, 1);
});
