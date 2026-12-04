import { link, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { constants } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createPaper } from '../trading/paper.mjs';
import { advanceForward, nextForwardTime } from '../trading/forward.mjs';
import { entryFeedStatuses } from '../trading/live-entry-gate.mjs';
import { tradeMetrics } from '../trading/trade-metrics.mjs';
import { acquirePaperLock, probePaperLock } from './paper-lock.mjs';

const barMs = 5 * 60_000;

async function readHealth(path){
  let file;
  try{
    file=await open(path+'.health.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const info=await file.stat();
    if(!info.isFile()||info.size>4096)return {status:'invalid'};
    const data=JSON.parse(await file.readFile('utf8'));
    const now=Date.now();
    const times=['lastCycleSuccessAt','lastRestSuccessAt','lastFailureAt'];
    const counters=['failures','consecutiveFailures','processed','blocked'];
    const retryAt = data?.retryAt ?? null;
    const validRetry = data?.phase === 'rate_limited'
      ? Number.isSafeInteger(retryAt) && retryAt > data.startedAt && retryAt <= 8_640_000_000_000_000
      : retryAt === null;
    if(data?.version!==1||!['starting','running','poll_failed','rate_limited','stopped'].includes(data.phase)||!validRetry||
      !Number.isSafeInteger(data.startedAt)||data.startedAt<0||!Number.isSafeInteger(data.updatedAt)||
      data.updatedAt<data.startedAt||data.updatedAt>now||typeof data.streamReady!=='boolean'||
      ![null,'no_closed_bars','processed_bars','opened_position','closed_trade'].includes(data.lastCycleOutcome)||
      counters.some(key=>!Number.isSafeInteger(data[key])||data[key]<0)||
      times.some(key=>data[key]!==null&&(!Number.isSafeInteger(data[key])||
        data[key]<data.startedAt||data[key]>data.updatedAt))){
      return {status:'invalid'};
    }
    const ageMs=now-data.updatedAt;
    const status=data.phase==='stopped'?'stopped':ageMs>180000?'stale':data.phase;
    return {status,startedAt:new Date(data.startedAt).toISOString(),
      updatedAt:new Date(data.updatedAt).toISOString(),ageMs,lastCycleOutcome:data.lastCycleOutcome,
      streamReadyAtLastUpdate:ageMs<=180000&&data.streamReady&&status!=='stopped',
      ...(status === 'running' && entryFeedStatuses.includes(data.entryFeedStatus)
        ? { entryFeedStatus: data.entryFeedStatus } : {}),
      ...(status === 'rate_limited' ? { retryAt: new Date(retryAt).toISOString() } : {}),
      ...Object.fromEntries(times.map(key=>[key,data[key]===null?null:new Date(data[key]).toISOString()])),
      ...Object.fromEntries(counters.map(key=>[key,data[key]]))};
  }catch(error){
    return {status:error.code==='ENOENT'?'unavailable':'invalid'};
  }finally{
    await file?.close();
  }
}

async function readCheckpoint(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let state;
  try {
    if (!(await file.stat()).isFile()) throw new Error('Состояние должно храниться в обычном файле');
    state = JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
  if (state?.symbol !== 'ETHUSDT' || state.interval !== '5') throw new Error('Файл состояния должен содержать сессию ETHUSDT 5m');
  if (state.config?.balance !== 50) throw new Error('Начальный баланс сессии должен быть 50 USDT');
  advanceForward(state, [], state.startedAt);
  const now = Date.now();
  if (state.startedAt > now || (state.lastTime !== null && state.lastTime + barMs > now)) {
    throw new Error('Контрольная точка содержит будущие временные отметки');
  }
  return state;
}

async function publishCheckpoint(state, target, owner) {
  const parent = dirname(target);
  const staging = await mkdtemp(join(parent, '.eth50-snapshot-'));
  const temporary = join(staging, 'checkpoint.json');
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(`${JSON.stringify(state)}\n`);
      if (owner) await file.chown(owner.uid, owner.gid);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const directory = await open(parent, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function restoreCheckpoint(state, target) {
  const parent = await realpath(dirname(target));
  const canonicalTarget = join(parent, basename(target));
  const owner = process.getuid?.() === 0 ? await stat(parent) : undefined;
  const lock = await acquirePaperLock(canonicalTarget, owner);
  try {
    await publishCheckpoint(state, canonicalTarget, owner);
  } finally {
    await lock.close();
  }
}

async function compareCheckpoints(beforePath, afterPath, { requireBackfill = false } = {}) {
  const [before, after] = await Promise.all([readCheckpoint(beforePath), readCheckpoint(afterPath)]);
  const issues = [];
  let barsAdvanced = null;
  let tradesAdded = null;
  if (before.startedAt !== after.startedAt || before.strategy !== after.strategy ||
      !isDeepStrictEqual(before.config, after.config)) {
    issues.push('session_mismatch');
  } else {
    barsAdvanced = (nextForwardTime(after) - nextForwardTime(before)) / barMs;
    if (barsAdvanced < 0) issues.push('cursor_rollback');
    const priorTrades = before.checkpoint.journal;
    const laterTrades = after.checkpoint.journal;
    if (priorTrades.some((trade, index) => !isDeepStrictEqual(trade, laterTrades[index]))) {
      issues.push('journal_changed');
    } else {
      tradesAdded = laterTrades.length - priorTrades.length;
      if (barsAdvanced === 0) {
        const original = createPaper(before.config, before.checkpoint).save();
        const restored = createPaper(after.config, after.checkpoint).save();
        // The operator may engage the entry halt even when no new bars arrive.
        if (restored.limits.killSwitch) original.limits.killSwitch = true;
        if (!isDeepStrictEqual(original, restored)) issues.push('checkpoint_changed_without_new_bars');
        else if (requireBackfill) issues.push('backfill_not_observed');
      }
      const firstAdded = laterTrades[priorTrades.length];
      if (firstAdded && before.lastTime !== null &&
          (firstAdded.exitTime <= before.lastTime ||
            (firstAdded.entryTime <= before.lastTime &&
              firstAdded.entryTime !== before.checkpoint.position?.entryTime))) {
        issues.push('retroactive_trade');
      }
    }
  }
  console.log(JSON.stringify({ ok: issues.length === 0, issues, barsAdvanced, tradesAdded }));
  if (issues.length) process.exitCode = 2;
}

async function main(args) {
  const usage = 'node scripts/paper-status.mjs [--check] STATE | --compare BEFORE AFTER [--require-backfill] | --snapshot SOURCE DESTINATION | --restore BACKUP STATE';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  if (['--compare', '--snapshot', '--restore'].includes(args[0])) {
    const [mode, first, second, flag] = args;
    const requireBackfill = mode === '--compare' && flag === '--require-backfill';
    if (args.length !== (requireBackfill ? 4 : 3) || !first || !second || first.startsWith('--') || second.startsWith('--')) {
      throw new Error(usage);
    }
    if (mode === '--compare') {
      await compareCheckpoints(first, second, { requireBackfill });
    } else {
      const state = await readCheckpoint(first);
      const target = resolve(second);
      if (mode === '--restore') await restoreCheckpoint(state, target);
      else await publishCheckpoint(state, target);
      console.log(JSON.stringify({ ok: true }));
    }
    return;
  }
  const check = args[0] === '--check';
  const [path] = check ? args.slice(1) : args;
  if (!path || path.startsWith('--') || args.length !== (check ? 2 : 1)) {
    throw new Error(usage);
  }
  const state = await readCheckpoint(path);
  const expected = nextForwardTime(state);
  const now = Date.now();
  const backlog = Math.max(0, Math.floor((now - expected) / barMs));
  const runnerHealth = await readHealth(path);
  if (check) {
    const issues = [];
    if (runnerHealth.status !== 'running') issues.push(runnerHealth.status);
    if (runnerHealth.status === 'running') {
      const lockStatus = await probePaperLock(path);
      if (lockStatus !== 'held') issues.push(`runner_lock_${lockStatus}`);
      if (!runnerHealth.streamReadyAtLastUpdate) issues.push('stream_not_ready');
    }
    // A closed candle can wait for the next one-minute poll.
    if (now - (expected + barMs) > 90_000) issues.push('bars_overdue');
    console.log(JSON.stringify({ healthy: issues.length === 0, issues,
      runnerStatus: runnerHealth.status, closedBarsPending: backlog,
      ...(runnerHealth.entryFeedStatus ? { entryFeedStatus: runnerHealth.entryFeedStatus } : {}),
      ...(runnerHealth.startedAt ? { runnerStartedAt: runnerHealth.startedAt } : {}),
      ...(runnerHealth.retryAt ? { retryAt: runnerHealth.retryAt } : {}) }));
    if (issues.length) process.exitCode = 2;
    return;
  }
  const engine = createPaper(state.config, state.checkpoint);
  const account = engine.snapshot();
  const journal = engine.journal();
  const metrics = tradeMetrics(journal);
  const lastClosedTrade = journal.at(-1) ?? null;
  const lastProcessedBarAgeMs = state.lastTime === null ? null : Math.max(0, now - (state.lastTime + barMs));
  const iso = time => new Date(time).toISOString();
  console.log(JSON.stringify({
    runnerHealth,
    mode: 'paper', symbol: state.symbol, strategy: state.strategy, interval: state.interval,
    startedAt: iso(state.startedAt), lastBarOpen: state.lastTime === null ? null : iso(state.lastTime),
    nextBarClose: iso(expected + barMs), closedBarsPending: backlog,
    lastProcessedBarAgeMs,
    processedDataFreshness: backlog > 0 ? 'behind' : state.lastTime === null ? 'waiting_for_first_bar' : 'up_to_date',
    equity: account.equity, cash: account.cash, position: account.position,
    trades: account.trades, lastClosedTrade, realizedNetProfit: metrics.netProfit, fees: account.fees,
    maxDrawdown: account.maxDrawdown, dailyHalted: account.dailyHalted,
    weeklyHalted: account.weeklyHalted, drawdownHalted: account.halted,
    killSwitch: account.killSwitch,
  }, null, 2));
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
