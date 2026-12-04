import { mkdtemp, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquirePaperLock } from './paper-lock.mjs';
import { downloadLinearResearchHistory, validateLinearReplay } from '../trading/history-download.mjs';
import { advanceFuturesGrid, planFuturesGrid, replayFuturesGrid, sameFuturesGrid } from '../trading/futures-grid.mjs';

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

async function marketRow(endpoint, symbol, predicate) {
  const url = new URL('https://api.bybit.com/v5/market/' + endpoint);
  url.search = new URLSearchParams({ category: 'linear', symbol });
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw Error(`Bybit ${endpoint}: HTTP ${response.status}`);
  const body = await response.json();
  const row = body.retCode === 0 && body.result?.category === 'linear' &&
    Array.isArray(body.result.list) && body.result.list.find(row => row.symbol === symbol && predicate(row));
  if (!row) throw Error(`Bybit ${endpoint}: отсутствуют сведения о ${symbol}`);
  return row;
}

async function marketRules(symbol) {
  const [instrument, risk] = await Promise.all([
    marketRow('instruments-info', symbol, row => row.status === 'Trading' && row.contractType === 'LinearPerpetual' && row.quoteCoin === 'USDT'),
    marketRow('risk-limit', symbol, row => row.isLowestRisk === 1),
  ]);
  return { instrument, risk };
}

function checkedPlan(config, { instrument, risk }) {
  const maintenanceRate = Number(risk?.maintenanceMargin);
  const riskLimit = Number(risk?.riskLimitValue);
  if (!instrument || risk?.symbol !== instrument.symbol || risk?.isLowestRisk !== 1 ||
      !Number.isFinite(riskLimit) || riskLimit <= 0 ||
      !Number.isFinite(Number(risk.maxLeverage)) || config.leverage > Number(risk.maxLeverage)) {
    throw Error('Нет действующего базового уровня риска для конфигурации.');
  }
  const settings = { ...config, maintenanceRate, maxNotional: riskLimit };
  const grid = planFuturesGrid(settings, instrument);
  if (grid.qty * grid.bands.length * grid.levels.at(-1) > riskLimit) throw Error('Номинал превышает базовый уровень риска.');
  return { grid, settings };
}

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
      while (!controller.signal.aborted) {
        try {
          if (state?.report.stopped) {
            console.log(JSON.stringify(state.report));
            return;
          }
          if (Date.now() >= nextRulesAt) {
            rules = await marketRules(symbol);
            nextRulesAt = Date.now() + 15 * 60_000;
          }
          const { grid } = checkedPlan(config, rules);
          if (state && (state.interval !== intervalMinutes + 'm' ||
              !sameFuturesGrid(state.grid, grid))) throw new RangeError('Конфигурация сохранённого бота изменилась.');
          const end = Math.floor((Date.now() - 15000) / duration) * duration;
          const start = state?.cursor ?? end - 2 * duration;
          if (!state || end - start >= 2 * duration) {
            const history = await downloadLinearResearchHistory({ symbol, start,
              end: Math.min(end, start + 288 * duration), intervalMinutes,
              fundingIntervalMinutes: rules.instrument.fundingInterval, signal: controller.signal });
            const updated = advanceFuturesGrid(grid, history, state, { seedOnly: !state, entryFrom: Math.max(entryFrom, end - duration) });
            if (controller.signal.aborted) return;
            await commitCheckpoint(statePath, updated);
            state = updated;
            console.log(JSON.stringify({ cursor: state.cursor, equity: state.report.equity,
              cycles: state.report.cycles, breakoutPause: state.report.breakoutPause, stopped: state.report.stopped }));
            if (state.report.stopped) return;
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
        await delay(30000, undefined, { signal: controller.signal });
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
  const usage = 'futures-grid.mjs capture SYMBOL START_UTC END_UTC [1|5|15] | plan/replay CONFIG.json SNAPSHOT.json | paper-step CONFIG.json SNAPSHOT.json STATE.json | paper-live CONFIG.json SYMBOL STATE.json [1|5|15] [--once] | paper-status STATE.json';
  if (mode === '--help') return console.log(usage);
  if (mode === 'paper-status' && args.length === 1) {
    return console.log(JSON.stringify((await loadCheckpoint(args[0])).report, null, 2));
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
    const updated = advanceFuturesGrid(grid, snapshot.history, state);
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
