import { createInterface } from 'node:readline';
import { entryFeedStatuses } from '../trading/live-entry-gate.mjs';

const minuteMs = 60_000;
const maxMinutes = 31 * 24 * 60;
const activeRunnerStatuses = new Set(['starting', 'running', 'poll_failed', 'rate_limited']);
const knownIssues = new Set([
  'starting', 'poll_failed', 'rate_limited', 'stopped', 'stale', 'unavailable', 'invalid',
  'stream_not_ready', 'bars_overdue',
]);

function parseMinute(value) {
  const ms = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(value ?? '') ||
      !Number.isFinite(ms) || new Date(ms).toISOString() !== value.replace('Z', '.000Z')) {
    throw new Error('Границы отчёта задаются в UTC с точностью до минуты: YYYY-MM-DDTHH:MM:00Z');
  }
  return ms / minuteMs;
}

async function main([from, to, ...extra]) {
  if (from === '--help' && to === undefined) {
    console.log('journalctl … -o json | node scripts/paper-health-report.mjs FROM_UTC TO_UTC');
    return;
  }
  const first = parseMinute(from);
  const end = parseMinute(to);
  if (extra.length || end <= first || end - first > maxMinutes) {
    throw new Error('Укажите одно окно отчёта длительностью от минуты до 31 дня');
  }

  if (end > Math.floor(Date.now() / minuteMs)) {
    throw new Error('Окно отчёта должно заканчиваться не позже текущей минуты');
  }

  const samples = new Map();
  const runnerStarts = new Set();
  const entryFeedSlots = new Map();
  let unreadableRecords = 0;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      unreadableRecords++;
      continue;
    }
    const timestamp = entry?.__REALTIME_TIMESTAMP;
    if (typeof timestamp !== 'string' || !/^\d+$/.test(timestamp) ||
        !Number.isSafeInteger(Number(timestamp))) {
      unreadableRecords++;
      continue;
    }
    const slot = Math.floor(Number(timestamp) / (minuteMs * 1000));
    if (slot < first || slot >= end) continue;

    // Multiple checks in one minute cannot erase a failure in that minute.
    const issues = samples.get(slot) ?? new Set();
    samples.set(slot, issues);
    let sample;
    try {
      sample = JSON.parse(entry.MESSAGE);
    } catch {
      // A checkpoint read failure produces stderr instead of a JSON sample.
    }
    if (activeRunnerStatuses.has(sample?.runnerStatus) && typeof sample.runnerStartedAt === 'string') {
      const started = Date.parse(sample.runnerStartedAt);
      if (started >= 0 && started <= Number(timestamp) / 1000 &&
          new Date(started).toISOString() === sample.runnerStartedAt) {
        runnerStarts.add(started);
      }
    }
    if (sample?.runnerStatus === 'running' && entryFeedStatuses.includes(sample.entryFeedStatus)) {
      const slots = entryFeedSlots.get(sample.entryFeedStatus) ?? new Set();
      slots.add(slot);
      entryFeedSlots.set(sample.entryFeedStatus, slots);
    }
    if (sample?.healthy === true && sample.runnerStatus === 'running' &&
        Array.isArray(sample.issues) && sample.issues.length === 0) continue;
    if (sample?.healthy === false && Array.isArray(sample.issues) && sample.issues.length) {
      for (const issue of sample.issues) {
        issues.add(knownIssues.has(issue) ? issue : 'invalid_sample');
      }
    } else {
      issues.add('invalid_sample');
    }
  }

  const counts = { healthyMinutes: 0, unhealthyMinutes: 0, missingMinutes: 0 };
  let longestWithoutHealthyMinutes = 0;
  let streak = 0;
  const issueMinutes = {};
  for (let slot = first; slot < end; slot++) {
    const sample = samples.get(slot);
    if (sample?.size === 0) {
      counts.healthyMinutes++;
      streak = 0;
    } else {
      counts[sample ? 'unhealthyMinutes' : 'missingMinutes']++;
      for (const issue of sample ?? []) issueMinutes[issue] = (issueMinutes[issue] ?? 0) + 1;
      longestWithoutHealthyMinutes = Math.max(longestWithoutHealthyMinutes, ++streak);
    }
  }
  const runnerStartsInWindow = [...runnerStarts].filter(time => time >= first * minuteMs).length;
  const entryFeedMinutes = Object.fromEntries([...entryFeedSlots].map(([status, slots]) => [status, slots.size]));
  console.log(JSON.stringify({ from, to, expectedMinutes: end - first, ...counts,
    runnerRunsObserved: runnerStarts.size, runnerStartsInWindow,
    longestWithoutHealthyMinutes, issueMinutes, entryFeedMinutes, unreadableRecords }, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
