import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createPaper } from '../trading/paper.mjs';
import { advanceForward, entryDecisions, nextForwardTime } from '../trading/forward.mjs';
import { realizedExecutionCosts, tradeMetrics } from '../trading/trade-metrics.mjs';
import { paperJournalCsv } from '../trading/paper-journal.mjs';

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

async function main(args, waiting = false) {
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
  const [path, ...extra] = includeJournal || journalCsv || require72Hours || verifyArchive ? args.slice(1) : args;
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
  const state = JSON.parse(checkpointBytes.toString('utf8'));
  if (state?.symbol !== 'ETHUSDT' || state.interval !== '5') throw new Error('Файл состояния должен содержать сессию ETHUSDT 5m');
  if (state.config?.balance !== 50) throw new Error('Начальный баланс сессии должен быть 50 USDT');
  advanceForward(state, [], state.startedAt);
  const engine = createPaper(state.config, state.checkpoint);
  const account = engine.snapshot();
  const journal = engine.journal();
  const metrics = tradeMetrics(journal);
  const lastClosedTrade = journal.at(-1) ?? null;
  const barMs = 5 * 60_000;
  const expected = nextForwardTime(state);
  const now = Date.now();
  if (state.startedAt > now || (state.lastTime !== null && state.lastTime + barMs > now)) {
    throw new Error('Контрольная точка содержит будущие временные отметки');
  }
  const backlog = Math.max(0, Math.floor((now - expected) / barMs));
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
