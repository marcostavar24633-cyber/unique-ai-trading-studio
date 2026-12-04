import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { constants } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createPaper } from '../trading/paper.mjs';
import { advanceForward, entryDecisions, nextForwardTime } from '../trading/forward.mjs';
import { entryFeedStatuses } from '../trading/live-entry-gate.mjs';
import { realizedExecutionCosts, tradeMetrics } from '../trading/trade-metrics.mjs';
import { acquirePaperLock, probePaperLock } from './paper-lock.mjs';

import { setTimeout as delay } from 'node:timers/promises';
import { paperJournalCsv } from '../trading/paper-journal.mjs';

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

const sha256 = contents => createHash('sha256').update(contents).digest('hex');

async function syncDirectory(path) {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readRegularFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Состояние должно храниться в обычном файле');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function verifyArchiveFiles(path, checkpointBytes, report, journal) {
  const manifest = JSON.parse(await readRegularFile(join(path, 'manifest.json')));
  const reportBytes = await readRegularFile(join(path, 'report.json'));
  if (manifest?.version !== 1 || manifest.sha256?.['checkpoint.json'] !== sha256(checkpointBytes) ||
      manifest.sha256?.['report.json'] !== sha256(reportBytes)) {
    throw new Error('Контрольные суммы или версия архива не совпадают');
  }
  const archived = JSON.parse(reportBytes);
  const accountFields = [
    'equity', 'cash', 'position', 'trades', 'lastClosedTrade', 'realizedNetProfit', 'fees',
    'realizedTradeMetrics', 'observedTradePerformance', 'maxDrawdown', 'dailyHalted',
    'weeklyHalted', 'drawdownHalted', 'killSwitch',
  ];
  if (!report.continuousObservation?.reached72Hours || !isDeepStrictEqual(manifest.observation, report.continuousObservation) ||
      !isDeepStrictEqual(archived?.continuousObservation, report.continuousObservation) ||
      !isDeepStrictEqual(archived?.journal, journal) ||
      archived?.mode !== report.mode || archived.symbol !== report.symbol ||
      archived.interval !== report.interval || archived.strategy !== report.strategy) {
    throw new Error('Отчёт архива расходится с контрольной точкой');
  }
  const mismatchedField = accountFields.find(key => !isDeepStrictEqual(archived[key], report[key]));
  if (mismatchedField) throw new Error(`Отчёт архива расходится с контрольной точкой: ${mismatchedField}`);
  return manifest;
}

async function readCheckpoint(path) {
  return validateCheckpoint(await readRegularFile(path));
}

function validateCheckpoint(bytes) {
  const state = JSON.parse(bytes.toString('utf8'));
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

async function main(args, waiting = false) {
  const usage = 'node scripts/paper-status.mjs [--check|--journal|--journal-csv|--require-72h] STATE | --archive STATE DIRECTORY [RUNNER_SHA] | --watch-archive STATE DIRECTORY [RUNNER_SHA] | --verify-archive DIRECTORY | --compare BEFORE AFTER [--require-backfill] | --snapshot SOURCE DESTINATION | --restore BACKUP STATE';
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
  if (args[0] === '--watch-archive') {
    const archiveArgs = ['--archive', ...args.slice(1)];
    while (await main(archiveArgs, true) === 2) await delay(60_000);
    return;
  }
  const archive = args[0] === '--archive';
  const verifyArchive = args[0] === '--verify-archive';
  const includeJournal = args[0] === '--journal' || archive;
  const journalCsv = args[0] === '--journal-csv';
  const require72Hours = args[0] === '--require-72h';
  const [path, ...extra] = check || includeJournal || journalCsv || require72Hours || verifyArchive ? args.slice(1) : args;
  if (!path || path.startsWith('-') || (archive ? extra.length < 1 || extra.length > 2 : extra.length > 0)) {
    if (archive) throw new Error('Укажите путь: node scripts/paper-status.mjs --archive state.json archive-directory [runner-commit]');
    if (verifyArchive) throw new Error('Укажите путь: node scripts/paper-status.mjs --verify-archive archive-directory');
    throw new Error('Укажите путь: node scripts/paper-status.mjs [--journal|--journal-csv|--require-72h] /path/to/state.json');
  }
  const [archiveRoot, runnerCommit = null] = extra;
  if (archive && runnerCommit !== null && !/^[a-f0-9]{40}$/.test(runnerCommit)) {
    throw new Error('Укажите полный SHA коммита запущенного runner');
  }
  const checkpointBytes = await readRegularFile(verifyArchive ? join(path, 'checkpoint.json') : path);
  const state = validateCheckpoint(checkpointBytes);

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
  const observed = state.continuousObservation;
  const validObservation = observed && typeof observed.runId === 'string' && observed.runId.length > 0 &&
    Number.isSafeInteger(observed.gateSince) && observed.gateSince >= state.startedAt &&
    Number.isSafeInteger(observed.firstOpen) && observed.firstOpen % barMs === 0 &&
    observed.firstOpen >= observed.gateSince && observed.firstOpen <= observed.lastOpen && observed.lastOpen === state.lastTime;
  if (journalCsv) {
    process.stdout.write(paperJournalCsv(state.symbol, journal));
    return;
  }
  const observationEnd = validObservation ? observed.lastOpen + barMs : null;
  const observedMs = validObservation ? observationEnd - observed.firstOpen : 0;
  const reached72Hours = observedMs >= 72 * 3_600_000;
  const observedTrades = validObservation ? journal.filter(trade =>
    trade.entryTime >= observed.firstOpen && trade.exitTime < observationEnd
  ) : null;
  const entryObservation = state.lastEntryObservation;
  const validEntryObservation = entryObservation &&
    Number.isSafeInteger(entryObservation.firstOpen) && entryObservation.firstOpen % barMs === 0 &&
    entryObservation.firstOpen >= state.startedAt && entryObservation.firstOpen <= entryObservation.lastOpen &&
    entryObservation.lastOpen === state.lastTime &&
    Number.isSafeInteger(entryObservation.blocked) && entryObservation.blocked >= 0 &&
    entryObservation.blocked <= (entryObservation.lastOpen - entryObservation.firstOpen) / barMs + 1 &&
    ['rest_only','catch_up','unconfirmed','observed'].includes(entryObservation.source);
  const decisions = entryObservation?.decisions;
  const validDecisions = validEntryObservation && decisions &&
    entryDecisions.every(key => Number.isSafeInteger(decisions[key]) && decisions[key] >= 0) &&
    decisions.marketDataBlocked === entryObservation.blocked &&
    entryDecisions.reduce((sum,key) => sum + decisions[key], 0) ===
      (entryObservation.lastOpen - entryObservation.firstOpen) / barMs + 1;
  const report = {
    runnerHealth,
    mode: 'paper', symbol: state.symbol, strategy: state.strategy, interval: state.interval,
    startedAt: iso(state.startedAt), lastBarOpen: state.lastTime === null ? null : iso(state.lastTime),
    nextBarClose: iso(expected + barMs), closedBarsPending: backlog,
    lastProcessedBarAgeMs,
    processedDataFreshness: backlog > 0 ? 'behind' : state.lastTime === null ? 'waiting_for_first_bar' : 'up_to_date',
    continuousObservation: validObservation ? { from: iso(observed.firstOpen), through: iso(observationEnd),
      durationMs: observedMs, reached72Hours } : null,
    lastEntryObservation: validEntryObservation ? {
      from: iso(entryObservation.firstOpen), through: iso(entryObservation.lastOpen + barMs),
      blockedBars: entryObservation.blocked, source: entryObservation.source,
      ...(validDecisions ? {decisions:Object.fromEntries(entryDecisions.map(key=>[key,decisions[key]]))} : {}),
    } : null,
    observedTradePerformance: observedTrades ? {
      closedTrades: observedTrades.length, ...tradeMetrics(observedTrades),
      components: realizedExecutionCosts(observedTrades, state.config),
    } : null,
    equity: account.equity, cash: account.cash, position: account.position,
    trades: account.trades, lastClosedTrade, realizedNetProfit: metrics.netProfit, fees: account.fees,
    realizedTradeMetrics: { ...metrics, components: realizedExecutionCosts(journal, state.config) },
    maxDrawdown: account.maxDrawdown, dailyHalted: account.dailyHalted,
    weeklyHalted: account.weeklyHalted, drawdownHalted: account.halted,
    killSwitch: account.killSwitch,
    ...(includeJournal ? { journal } : {}),
  };
  if (archive) {
    if (!reached72Hours) {
      if (waiting) return 2;
      console.error('Нет подтверждённого 72-часового интервала');
      process.exitCode = 2;
      return;
    }
    const root = resolve(archiveRoot);
    const firstCreated = await mkdir(root, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(root, '.paper-72h-'));
    const checkpointHash = sha256(checkpointBytes);
    const destination = join(root, 'paper-72h-' + checkpointHash);
    const reportBytes = JSON.stringify(report, null, 2) + '\n';
    const manifest = {
      version: 1,
      runnerCommit,
      observation: report.continuousObservation,
      sha256: { 'checkpoint.json': checkpointHash, 'report.json': sha256(reportBytes) },
    };
    try {
      const fileOptions = { mode: 0o600, flush: true };
      await writeFile(join(staging, 'checkpoint.json'), checkpointBytes, fileOptions);
      await writeFile(join(staging, 'report.json'), reportBytes, fileOptions);
      await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', fileOptions);
      await syncDirectory(staging);
      await rename(staging, destination);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error;
      const archivedCheckpoint = await readRegularFile(join(destination, 'checkpoint.json'));
      if (!archivedCheckpoint.equals(checkpointBytes)) throw new Error('В архиве сохранена другая контрольная точка');
      const existing = await verifyArchiveFiles(destination, archivedCheckpoint, report, journal);
      if (runnerCommit !== null && existing.runnerCommit !== runnerCommit) {
        throw new Error('Архив содержит другой SHA runner');
      }
    }
    await syncDirectory(root);
    if (firstCreated) {
      const existingParent = dirname(firstCreated);
      for (let parent = dirname(root); ; parent = dirname(parent)) {
        await syncDirectory(parent);
        if (parent === existingParent) break;
      }
    }
    console.log(destination);
    return;
  }
  if (verifyArchive) {
    const manifest = await verifyArchiveFiles(path, checkpointBytes, report, journal);
    console.log(JSON.stringify({verified:true, observation:manifest.observation, runnerCommit:manifest.runnerCommit}, null, 2));
    return;
  }
  console.log(JSON.stringify(report, null, 2));
  if (require72Hours && !reached72Hours) process.exitCode = 2;
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
