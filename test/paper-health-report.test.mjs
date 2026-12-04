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
  const failed = { healthy: false, issues: ['poll_failed'] };
  const result = run([
    record(-1, ok), record(0, ok), record(1, failed), record(1, ok), record(1, failed),
    record(3, 'Private checkpoint path'), record(4, { healthy: false, issues: ['rate_limited', 'stopped', 'private'] }),
    record(5, ok), record(7, ok), 'corrupt input',
  ].join('\n'));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    from: start, to: end, expectedMinutes: 7, healthyMinutes: 2, unhealthyMinutes: 3,
    missingMinutes: 2, longestWithoutHealthyMinutes: 4, unreadableRecords: 1,
    issueMinutes: { poll_failed: 1, invalid_sample: 2, rate_limited: 1, stopped: 1 },
  });
  assert.doesNotMatch(result.stdout, /private/i);
});

test('private journal report identifies an empty window and rejects invalid periods', () => {
  assert.equal(JSON.parse(run('').stdout).missingMinutes, 7);
  for (const args of [[end, start], ['2025-02-31T00:00:00Z', end],
    [start, '2025-03-01T00:00:00Z'], [start, '2025-01-01T00:07:01Z']]) {
    assert.equal(run('', ...args).status, 1);
  }
});
