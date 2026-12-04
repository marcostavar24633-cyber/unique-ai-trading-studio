import { mkdtemp, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquirePaperLock } from './paper-lock.mjs';
import { downloadLinearResearchHistory, validateLinearReplay } from '../trading/history-download.mjs';
import { advanceFuturesGrid, replayFuturesGrid, sameFuturesGrid } from '../trading/futures-grid.mjs';
import { gridLiquidity, gridLiquidityInWindow, inspectGridLiquidity } from '../trading/futures-grid-liquidity.mjs';
import { auditGridCheckpoint } from '../trading/futures-grid-audit.mjs';
import { gridJournalCsv } from '../trading/paper-journal.mjs';
import { checkedPlan, marketRules } from '../trading/futures-grid-market.mjs';

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

const checksum = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');

async function loadCheckpoint(path, { optional = false } = {}) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) throw Error('Состояние должно храниться в обычном файле.');
    const { state, sha256, version } = JSON.parse(await file.readFile('utf8'));
    if (version !== 1 || !state?.report || !Number.isSafeInteger(state.cursor) || state.cursor < 0 ||
        state.cursor !== state.lastTrade?.[0] || state.cursor !== state.lastMark?.[0] ||
        sha256 !== checksum(state)) throw Error('Контрольная точка повреждена.');
    return state;
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  } finally { await file?.close(); }
}

async function commitCheckpoint(path, state) {
  const parent = dirname(path);
  const directory = await open(parent, constants.O_DIRECTORY | constants.O_RDONLY);
  let staging;
  try {
    staging = await mkdtemp(join(parent, '.grid-checkpoint-'));
    const temp = join(staging, 'state.json');
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify({ version: 1, state, sha256: checksum(state) }) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await rename(temp, path);
    await directory.sync();
  } finally {
    await directory.close();
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

async function withGridLock(path, run) {
  const statePath = join(await realpath(dirname(resolve(path))), basename(path));
  const lock = await acquirePaperLock(statePath);
  try { return await run(statePath, await loadCheckpoint(statePath, { optional: true })); }
  finally { await lock.close(); }
}

// Allow Bybit time to publish closed candles before treating them as available.
const latestClosedEnd = (now, duration) => Math.floor((now - 15_000) / duration) * duration;

function summarizeCheckpoint({ cursor, interval, report }, now) {
  const duration = Number.parseInt(interval, 10) * 60_000;
  const expectedCursor = latestClosedEnd(now, duration) - duration;
  const pendingCandles = Math.max(0, (expectedCursor - cursor) / duration);
  const state = report.stopped ? 'stopped' : cursor > expectedCursor ? 'ahead' :
    pendingCandles > 0 ? 'behind' : 'current';
  return {
    symbol: report.symbol, interval, state, cursor, expectedCursor, pendingCandles,
    stopped: report.stopped, stoppedAt: report.stoppedAt,
    breakoutPause: report.breakoutPause ?? null,
    impulseBarsRemaining: report.impulseBarsRemaining ?? 0,
    liquidityCheck: report.grid.liquidityCheck ?? false,
    liquidityBlockedBars: report.liquidityBlockedBars ?? 0,
    openPositions: report.openPositions.length, cycles: report.cycles,
    equity: report.equity, accountPnl: report.accountPnl, maxDrawdown: report.maxDrawdown,
  };
}

async function runLive(config, symbol, path, intervalMinutes, once) {
  const duration = intervalMinutes * 60_000;
  const controller = new AbortController();
  const shutdown = () => controller.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  const entryFrom = Math.ceil(Date.now() / duration) * duration;
  try {
    await withGridLock(path, async (statePath, state) => {
      let rules, nextRulesAt = 0;
      const admission = new Map();
      while (!controller.signal.aborted) {
        let liquidityPolling = false;
        try {
          if (state?.report.stopped) {
            console.log(JSON.stringify(state.report));
            return;
          }
          if (Date.now() >= nextRulesAt) {
            rules = await marketRules(symbol, controller.signal);
            nextRulesAt = Date.now() + 15 * 60_000;
          }
          const { grid } = checkedPlan(config, rules);
          if (state && (state.interval !== intervalMinutes + 'm' ||
              !sameFuturesGrid(state.grid, grid))) throw new RangeError('Конфигурация сохранённого бота изменилась.');
          const now = Date.now();
          const nextOpen = (Math.floor(now / duration) + 1) * duration;
          liquidityPolling = grid.liquidityCheck;
          if (liquidityPolling && !admission.has(nextOpen) && nextOpen - now <= gridLiquidity.maxLeadMs) {
            for (const time of admission.keys()) if (time < nextOpen - 2 * duration) admission.delete(time);
            try {
              const price = (state?.report.levels ?? grid.levels).at(-1);
              const sample = await inspectGridLiquidity(symbol, price * grid.qty, { signal: controller.signal });
              if (gridLiquidityInWindow(sample, nextOpen)) {
                admission.set(nextOpen, sample.allowed);
                console.log(JSON.stringify({ barOpen: nextOpen, liquidity: sample }));
              }
            } catch (error) {
              if (controller.signal.aborted) return;
              console.error('Ликвидность: ' + error.message);
            }
          }
          const end = latestClosedEnd(Date.now(), duration);
          const start = state?.cursor ?? end - 2 * duration;
          if (!state || end - start >= 2 * duration) {
            const batchEnd = Math.min(end, start + 288 * duration);
            const history = await downloadLinearResearchHistory({ symbol, start,
              end: batchEnd, intervalMinutes,
              fundingIntervalMinutes: rules.instrument.fundingInterval, signal: controller.signal });
            const updated = advanceFuturesGrid(grid, history, state, { seedOnly: !state, entryFrom: Math.max(entryFrom, end - duration),
              entryAdmitted: time => !grid.liquidityCheck || admission.get(time) === true });
            if (controller.signal.aborted) return;
            await commitCheckpoint(statePath, updated);
            state = updated;
            console.log(JSON.stringify({ cursor: state.cursor, equity: state.report.equity,
              cycles: state.report.cycles, breakoutPause: state.report.breakoutPause,
              impulseBarsRemaining: state.report.impulseBarsRemaining, liquidityBlockedBars: state.report.liquidityBlockedBars, stopped: state.report.stopped }));
            if (state.report.stopped || once) return;
            if (batchEnd < end) continue;
          } else if (once) {
            console.log(JSON.stringify({ cursor: state.cursor, updated: false }));
          }
          if (once) return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (once || error instanceof RangeError ||
              ['EACCES', 'ENOSPC', 'EIO', 'EROFS'].includes(error.code)) throw error;
          console.error(error.message);
        }
        let pollMs = 30000;
        if (liquidityPolling) {
          const now = Date.now();
          const upcoming = (Math.floor(now / duration) + 1) * duration;
          const untilWindow = upcoming - gridLiquidity.maxLeadMs - now;
          if (!admission.has(upcoming)) {
            pollMs = untilWindow > 0 ? Math.min(pollMs, untilWindow) : Math.min(5000, upcoming - now);
          }
        }
        await delay(pollMs, undefined, { signal: controller.signal });
      }
    });
  } catch (error) {
    if (!controller.signal.aborted || error.name !== 'AbortError') throw error;
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
  }
}

async function main([mode, ...args]) {
  const usage = 'futures-grid.mjs capture SYMBOL START_UTC END_UTC [1|5|15] | plan/replay CONFIG.json SNAPSHOT.json | paper-step CONFIG.json SNAPSHOT.json STATE.json | paper-live CONFIG.json SYMBOL STATE.json [1|5|15] [--once] | paper-status STATE.json [--summary|--trades-csv|--audit]';
  if (mode === '--help') return console.log(usage);
  if (mode === 'paper-status' &&
      (args.length === 1 || (args.length === 2 && ['--summary', '--trades-csv', '--audit'].includes(args[1])))) {
    const state = await loadCheckpoint(args[0]);
    if (args[1] === '--trades-csv') return process.stdout.write(gridJournalCsv(state.report));
    if (args[1] === '--audit') {
      const audit = auditGridCheckpoint(state);
      console.log(JSON.stringify(audit, null, 2));
      if (!audit.ok) process.exitCode = 1;
      return;
    }
    const output = args[1] === '--summary' ? summarizeCheckpoint(state, Date.now()) : state.report;
    return console.log(JSON.stringify(output, null, 2));
  }
  if (mode === 'paper-live' && args.length >= 3 && args.length <= 5) {
    const once = args.at(-1) === '--once';
    const [config, symbol, path, interval = '5', ...extra] = once ? args.slice(0, -1) : args;
    if (extra.length || !config || !/^[A-Z0-9]+USDT$/.test(symbol) || !path ||
        !['1', '5', '15'].includes(interval)) throw Error(usage);
    return runLive(await readJson(config), symbol, path, Number(interval), once);
  }
  if (mode === 'capture' && (args.length === 3 || args.length === 4)) {
    const [symbol, from, to, interval = '5'] = args;
    const start = Date.parse(from), end = Date.parse(to), intervalMinutes = Number(interval);
    if (!/^[A-Z0-9]+USDT$/.test(symbol) || ![1, 5, 15].includes(intervalMinutes) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end > Date.now()) throw Error(usage);
    const rules = await marketRules(symbol);
    const history = await downloadLinearResearchHistory({ symbol, start, end, intervalMinutes,
      fundingIntervalMinutes: rules.instrument.fundingInterval, signal: AbortSignal.timeout(180000) });
    return console.log(JSON.stringify({ capturedAt: new Date().toISOString(), ...rules, history: validateLinearReplay(history).archive }));
  }
  const step = mode === 'paper-step';
  if (!(step ? args.length === 3 : ['plan', 'replay'].includes(mode) && args.length === 2)) throw Error(usage);
  const [config, snapshot] = await Promise.all(args.slice(0, 2).map(readJson));
  const { grid, settings } = checkedPlan(config, snapshot);
  if (step) return withGridLock(args[2], async (path, state) => {
    // Captured candles have no pre-open order book or ticker admission.
    const updated = advanceFuturesGrid(grid, snapshot.history, state, {
      entryAdmitted: () => !grid.liquidityCheck,
    });
    if (!state || updated.cursor !== state.cursor) await commitCheckpoint(path, updated);
    console.log(JSON.stringify(updated.report, null, 2));
  });
  const result = mode === 'plan' ? grid : replayFuturesGrid(settings, snapshot.instrument, snapshot.history);
  console.log(JSON.stringify(result, null, 2));
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
