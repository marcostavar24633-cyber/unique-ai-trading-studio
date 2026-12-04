import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateLinearReplay } from '../trading/history-download.mjs';
import { checkedPlan } from '../trading/futures-grid-market.mjs';
import { replayFuturesGrid } from '../trading/futures-grid.mjs';

const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'];
const expandedSymbols = ['ADAUSDT', 'LINKUSDT', 'AVAXUSDT', 'LTCUSDT', 'BNBUSDT'];
const trendSymbols = ['SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT'];
const dailySymbols = ['SOLUSDT', 'XRPUSDT', 'DOGEUSDT'];
const weekMs = 7 * 86400000;
const minCycles = 5;
const drawdownLimit = 0.10;
const regimeLimits = { maxDayMove: 0.03, maxWeekMove: 0.10 };
const base = { steps: 6, leverage: 2, balance: 50, walletBalance: 50,
  spacing: 'arithmetic', reserve: 0.2, stopLoss: 0.15 };
const modes = ['long', 'short', 'neutral'].flatMap(direction => [false, true].map(trailing => ({ direction, trailing })));
const costs = { standard: 0.0002, stress: 0.00155 };
const guards = [
  { id: 'fixed', direction: 'short', trailing: false },
  { id: 'trailing', direction: 'short', trailing: true },
  { id: 'exposure', direction: 'short', trailing: true, maxOpenNotional: 35 },
  { id: 'impulse', direction: 'short', trailing: true, impulsePause: { range: 0.02, calmBars: 2 } },
  { id: 'both', direction: 'short', trailing: true, maxOpenNotional: 35, impulsePause: { range: 0.02, calmBars: 2 } },
];

const liquidStudy = {
  minTurnover: 20_000_000,
  maxSpreadBpsForPaper: 10,
  candidates: [2, 3, 6].flatMap(steps => [1, 2, 3].flatMap(leverage => [0.10, 0.20].flatMap(quantile =>
    modes.map(mode => ({ ...mode, steps, leverage, quantile }))))),
};

function configuration(history, mode, startIndex) {
  const preceding = history.rows.slice(startIndex - weekMs / 300000, startIndex);
  const close = preceding.at(-1)[4];
  const prices = preceding.map(row => row[4]).sort((a, b) => a - b);
  const quantile = fraction => prices[Math.floor((prices.length - 1) * fraction)];
  const fraction = mode.quantile ?? 0.10;
  const weeklyMove = close / preceding[0][1] - 1;
  let direction = mode.direction;
  if (direction === 'weeklyTrend') direction = weeklyMove >= 0.02 ? 'long' : weeklyMove <= -0.02 ? 'short' : 'neutral';
  if (direction === 'fundingCarry') {
    const open = history.rows[startIndex][0];
    const previousFunding = history.fundingEvents.reduce((sum, event) =>
      event.time >= open - weekMs && event.time < open ? sum + event.rate : sum, 0);
    direction = previousFunding > 0 ? 'short' : previousFunding < 0 ? 'long' : 'neutral';
  }

  const lower = Math.min(quantile(fraction), close * 0.975);
  const upper = Math.max(quantile(1 - fraction), close * 1.025);
  return { ...base, steps: mode.steps ?? base.steps, leverage: mode.leverage ?? base.leverage,
    stopLoss: mode.stopLoss ?? base.stopLoss,
    lower, upper, direction,
    maxOpenNotional: mode.maxOpenNotional, impulsePause: mode.impulsePause, fillThroughBps: mode.fillThroughBps,
    trailing: mode.trailing ? { direction: 'both', min: lower * 0.90, max: upper * 1.10 } : null };
}

function evaluate(snapshot, history, mode, week, { closeAtEnd = false, wallets, accountGuards } = {}) {
  const from = history.start + week * weekMs;
  const to = from + weekMs;
  const first = (from - history.start) / 300000, end = (to - history.start) / 300000;
  const window = { ...history, start: from, end: to, rows: history.rows.slice(first, end),
    markPriceRows: history.markPriceRows.slice(first, end),
    fundingEvents: history.fundingEvents.filter(event => event.time >= from && event.time < to) };
  const config = configuration(history, mode, first);
  const priorTurnover = history.rows.slice(first - 288, first).reduce((sum, row) => sum + row[4] * row[5], 0);
  if (mode.quantile !== undefined && priorTurnover < liquidStudy.minTurnover) {
    const rejected = 'Расчётный оборот предыдущих 24 часов ниже порога ликвидности.';
    return { mode, from, to, priorTurnover, standard: { rejected }, stress: { rejected } };
  }
  if (mode.regime) {
    const last = history.rows[first - 1][4];
    const dayMove = Math.abs(last / history.rows[first - 288][1] - 1);
    const weekMove = Math.abs(last / history.rows[first - weekMs / 300000][1] - 1);
    if (dayMove > regimeLimits.maxDayMove || weekMove > regimeLimits.maxWeekMove) {
      const idle = { pnl: 0, drawdown: 0, cycles: 0, stopped: null, rejected: 'Слишком сильное направленное движение до начала недели.' };
      return { mode, from, to, priorTurnover, dayMove, weekMove, skipped: true, standard: idle, stress: idle };
    }
  }
  const results = Object.fromEntries(Object.entries(costs).map(([label, defaultFee]) => {
    const accountGuard = accountGuards?.[label];
    if (accountGuard?.halted) return [label, { inactiveAfterAccountHalt: true }];
    const makerFee = label === 'stress' ? mode.stressMakerFee ?? defaultFee : defaultFee;
    let settings;
    const walletBalance = wallets?.[label] ?? config.walletBalance;
    const balance = Math.min(config.balance, walletBalance);
    try { ({ settings } = checkedPlan({ ...config, makerFee, balance, walletBalance }, snapshot)); }
    catch (error) { return [label, { rejected: error.message }]; }
    const report = replayFuturesGrid(settings, snapshot.instrument, window, { closeAtEnd, trackEquityExtremes: !!wallets, accountGuard });
    return [label, { pnl: report.accountPnl, drawdown: report.maxDrawdown, cycles: report.cycles,
      stopped: report.stopped === 'window_close' ? null : report.stopped,
      ...(report.stopped === 'account_drawdown' ? { accountStoppedAt: report.stoppedAt } : {}),
      ...(wallets ? { openingWallet: walletBalance, closingWallet: report.equity, budget: balance,
        minEquity: report.minEquity, peakEquity: report.peakEquity } : {}),
      ...(closeAtEnd ? { settledPositions: report.journal.filter(trade => trade.reason === 'window_close').length } : {}),
      shifts: report.shifts.length, fundingPaid: report.fundingPaid, exposureBlocks: report.exposureBlocks,
      maxEntryExposure: report.maxEntryExposure, impulseCount: report.impulseCount }];
  }));
  return { mode, from, to, priorTurnover, directionUsed: config.direction, lower: config.lower, upper: config.upper, ...results };
}

function evaluateDaily(snapshot, history, mode, week) {
  const from = history.start + week * weekMs;
  const to = from + weekMs;
  const dayMs = weekMs / 7;
  const results = Object.fromEntries(Object.entries(costs).map(([label, makerFee]) => {
    let cash = 50, peak = 50, closeDrawdown = 0, maxDailyDrawdown = 0, cycles = 0, stopped = null;
    const days = [];
    for (let start = from; start < to; start += dayMs) {
      const first = (start - history.start) / 300000, end = first + 288;
      const preceding = history.rows.slice(first - 288, first);
      const turnover = preceding.reduce((sum, row) => sum + row[4] * row[5], 0);
      if (turnover < liquidStudy.minTurnover) {
        days.push({ start, turnover, skipped: 'turnover', pnl: 0 });
        continue;
      }
      const close = preceding.at(-1)[4];
      const prices = preceding.map(row => row[4]).sort((a, b) => a - b);
      const lower = Math.min(prices[Math.floor((prices.length - 1) * 0.10)], close * 0.99);
      const upper = Math.max(prices[Math.floor((prices.length - 1) * 0.90)], close * 1.01);
      const budget = Math.min(50, cash);
      const config = { ...base, lower, upper, steps: 4, direction: mode.direction,
        balance: budget, walletBalance: cash, makerFee, fillThroughBps: 10, maxOpenNotional: 35,
        impulsePause: { range: 0.02, calmBars: 2 },
        trailing: mode.trailing ? { direction: 'both', min: lower * 0.90, max: upper * 1.10 } : null };
      let settings;
      try { ({ settings } = checkedPlan(config, snapshot)); }
      catch (error) {
        days.push({ start, turnover, skipped: error.message, pnl: 0 });
        continue;
      }
      const window = { ...history, start, end: start + dayMs, rows: history.rows.slice(first, end),
        markPriceRows: history.markPriceRows.slice(first, end),
        fundingEvents: history.fundingEvents.filter(event => event.time >= start && event.time < start + dayMs) };
      const result = replayFuturesGrid(settings, snapshot.instrument, window, { closeAtEnd: true });
      cash = result.equity;
      peak = Math.max(peak, cash);
      closeDrawdown = Math.max(closeDrawdown, 1 - cash / peak);
      maxDailyDrawdown = Math.max(maxDailyDrawdown, result.maxDrawdown);
      cycles += result.cycles;
      if (result.stopped && result.stopped !== 'window_close') stopped = result.stopped;
      days.push({ start, turnover, pnl: result.accountPnl, cycles: result.cycles, stopped: result.stopped });
      if (stopped) break;
    }
    return [label, { pnl: cash - 50, drawdown: Math.max(closeDrawdown, maxDailyDrawdown),
      closeDrawdown, maxDailyDrawdown, cycles, stopped, days }];
  }));
  return { mode, from, to, ...results };
}

function passes(result) {
  return [result.standard, result.stress].every(run =>
    run.pnl > 0 && run.drawdown <= drawdownLimit && run.cycles >= minCycles && !run.stopped);
}

const weeklyControls = { quantile: 0.10, maxOpenNotional: 35,
  impulsePause: { range: 0.02, calmBars: 2 }, fillThroughBps: 10 };
const fixedXrpProfile = { direction: 'short', trailing: false, ...weeklyControls };
const xrpHoldoutStart = Date.parse('2026-12-04T13:30:00Z');

async function xrpHoldout(path) {
  const snapshot = JSON.parse(await readFile(path, 'utf8'));
  const { archive: history } = validateLinearReplay(snapshot.history);
  if (history.symbol !== 'XRPUSDT' || history.interval !== '5m' ||
      history.start !== xrpHoldoutStart - weekMs || history.end !== xrpHoldoutStart + weekMs) {
    throw Error('Для --xrp-holdout нужен XRPUSDT 5m за 27 ноября – 11 декабря 2026 года, границы 13:30 UTC.');
  }
  const profile = fixedXrpProfile;
  const control = evaluate(snapshot, history, profile, 1);
  console.log(JSON.stringify({ symbol: history.symbol, base, profile, costs, minCycles,
    drawdownLimit, cashBaseline: 0, control, passed: passes(control) }, null, 2));
}

async function readXrpStudy(path) {
  const snapshot = JSON.parse(await readFile(path, 'utf8'));
  const { archive: history } = validateLinearReplay(snapshot.history);
  if (history.symbol !== 'XRPUSDT' || history.interval !== '5m' ||
      history.end - history.start !== 4 * weekMs) {
    throw Error('Нужен четырёхнедельный снимок XRPUSDT 5m.');
  }
  return { snapshot, history };
}

async function xrpSettlement(path) {
  const { snapshot, history } = await readXrpStudy(path);
  const controls = [1, 2, 3].map(week => {
    const marked = evaluate(snapshot, history, fixedXrpProfile, week);
    const settled = evaluate(snapshot, history, fixedXrpProfile, week, { closeAtEnd: true });
    return { from: marked.from, to: marked.to, marked, settled,
      markedPassed: passes(marked), settledPassed: passes(settled) };
  });
  console.log(JSON.stringify({ symbol: history.symbol, base, profile: fixedXrpProfile, costs, minCycles,
    drawdownLimit, cashBaseline: 0, controls, passed: controls.every(control => control.settledPassed) }, null, 2));
}

function xrpWindows(datasets, linkAdjacent) {
  const barsPerWeek = weekMs / 300_000;
  return datasets.flatMap(({ snapshot, history }, index) => {
    const windows = [1, 2, 3].map(week => ({ snapshot, history, week }));
    const previous = datasets[index - 1]?.history;
    if (!linkAdjacent || previous?.end !== history.start) return windows;

    const firstWeek = {
      ...history,
      start: history.start - weekMs,
      end: history.start + weekMs,
      rows: [...previous.rows.slice(-barsPerWeek), ...history.rows.slice(0, barsPerWeek)],
      markPriceRows: [...previous.markPriceRows.slice(-barsPerWeek), ...history.markPriceRows.slice(0, barsPerWeek)],
      fundingEvents: [...previous.fundingEvents.filter(event => event.time >= history.start - weekMs),
        ...history.fundingEvents.filter(event => event.time < history.start + weekMs)],
    };
    return [{ snapshot, history: firstWeek, week: 1 }, ...windows];
  });
}

function summarizeXrpWallet(controls, label, accountHaltLimit) {
  let closingWallet = base.walletBalance;
  let closingPeak = closingWallet, accountPeak = closingWallet;
  let closeDrawdown = 0, accountDrawdown = 0, accountHaltedAt = null, inactiveWeeks = 0;
  for (const row of controls) {
    if (accountHaltedAt !== null) {
      row[label] = { inactiveAfterAccountHalt: true, openingWallet: closingWallet, closingWallet,
        pnl: 0, cycles: 0, drawdown: 0, stopped: null };
      inactiveWeeks++;
      continue;
    }
    const run = row[label];
    if (run.rejected) continue;
    closingWallet = run.closingWallet;
    closingPeak = Math.max(closingPeak, closingWallet);
    closeDrawdown = Math.max(closeDrawdown, 1 - closingWallet / closingPeak);
    // The local drawdown preserves the order of extrema inside this window.
    accountDrawdown = Math.max(accountDrawdown, 1 - run.minEquity / accountPeak, run.drawdown);
    accountPeak = Math.max(accountPeak, run.peakEquity);
    if (run.accountStoppedAt !== undefined || (accountHaltLimit !== undefined && accountDrawdown >= accountHaltLimit)) accountHaltedAt = run.accountStoppedAt ?? row.to;
  }
  return { closingWallet, closeDrawdown, accountDrawdown,
    ...(accountHaltLimit !== undefined ? { accountHaltedAt, inactiveWeeks } : {}) };
}

async function compareXrpProfiles(paths, profiles, { carryWallet = false, linkAdjacent = false } = {}) {
  const datasets = await Promise.all(paths.map(readXrpStudy));
  datasets.sort((a, b) => a.history.start - b.history.start);
  if (datasets.some(({ history }, index) => index > 0 && history.start < datasets[index - 1].history.end)) {
    throw Error('Снимки XRPUSDT пересекаются.');
  }
  const windows = xrpWindows(datasets, linkAdjacent);
  const includeSummary = carryWallet || datasets.length > 1 || profiles.some(profile => profile.regime);
  const variants = profiles.map(profile => {
    const wallets = carryWallet ? Object.fromEntries(Object.keys(costs).map(label => [label, base.walletBalance])) : undefined;
    const accountGuards = profile.intrabarAccountHalt ? Object.fromEntries(Object.keys(costs)
      .map(label => [label, { peak: base.walletBalance, limit: profile.accountHaltLimit, halted: false }])) : undefined;
    const controls = windows.map(({ snapshot, history, week }) => {
      const row = evaluate(snapshot, history, profile, week, { closeAtEnd: true, wallets, accountGuards });
      if (accountGuards) {
        for (const [label, guard] of Object.entries(accountGuards)) {
          const run = row[label];
          if (run.minEquity === undefined) continue;
          guard.halted = run.stopped === 'account_drawdown' ||
            Math.max(run.drawdown, 1 - run.minEquity / guard.peak) >= guard.limit;
          guard.peak = Math.max(guard.peak, run.peakEquity);
        }
      }
      if (wallets) {
        for (const label of Object.keys(wallets)) wallets[label] = row[label].closingWallet ?? wallets[label];
      }
      return row;
    });
    const skippedWeeks = controls.filter(row => row.skipped).length;
    const summary = includeSummary ? Object.fromEntries(Object.keys(costs).map(label => {
      const walletSummary = wallets ? summarizeXrpWallet(controls, label, profile.accountHaltLimit) : {};
      const runs = controls.map(row => row[label]).filter(run => !run.rejected && !run.inactiveAfterAccountHalt);
      return [label, { ...walletSummary, completedWeeks: runs.length,
        rejectedWeeks: controls.length - runs.length - skippedWeeks - (walletSummary.inactiveWeeks ?? 0),
        ...(profile.regime ? { skippedWeeks } : {}),
        pnl: runs.length || skippedWeeks ? runs.reduce((sum, run) => sum + run.pnl, 0) : null,
        maxDrawdown: runs.length || skippedWeeks ? Math.max(0, ...runs.map(run => run.drawdown)) : null,
        cycles: runs.reduce((sum, run) => sum + run.cycles, 0),
        stops: runs.filter(run => run.stopped).length }];
    })) : undefined;
    return { profile, controls, passedWeeks: controls.filter(passes).length, passed: controls.every(passes), summary };
  });
  console.log(JSON.stringify({ symbol: 'XRPUSDT', base, costs, minCycles,
    drawdownLimit, cashBaseline: 0, variants }, null, 2));
}

async function pooled(directories) {
  if (directories.length < 2) throw Error('Для --pooled передайте минимум два каталога.');
  const markets = [];
  const variants = modes.map(mode => ({ ...mode, ...weeklyControls }));
  for (const symbol of dailySymbols) {
    const datasets = [];
    for (const directory of directories) {
      const snapshot = JSON.parse(await readFile(join(directory, symbol + '.json'), 'utf8'));
      const { archive: history } = validateLinearReplay(snapshot.history);
      if (history.symbol !== symbol || history.interval !== '5m' || history.end - history.start !== 4 * weekMs) {
        throw Error('Ожидаются четырёхнедельные снимки по 5 минут для ' + symbol);
      }
      datasets.push({ snapshot, history });
    }
    datasets.sort((a, b) => a.history.start - b.history.start);
    if (datasets.some(({ history }, index) => index > 0 && history.start < datasets[index - 1].history.end)) {
      throw Error('Окна пересекаются: ' + symbol);
    }
    const first = datasets[0];
    const calibration = variants.map(mode => evaluate(first.snapshot, first.history, mode, 1));
    const selected = calibration.filter(passes).sort((a, b) => b.stress.pnl - a.stress.pnl)[0] ?? null;
    const controls = selected ? datasets.flatMap(({ snapshot, history }, index) =>
      (index === 0 ? [2, 3] : [1, 2, 3]).map(week => evaluate(snapshot, history, selected.mode, week))) : [];
    const eligible = controls.filter(row => !row.standard.rejected && !row.stress.rejected);
    const summary = Object.fromEntries(Object.keys(costs).map(key => {
      const runs = eligible.map(row => row[key]);
      return [key, { pnl: runs.reduce((sum, run) => sum + run.pnl, 0),
        positiveWeeks: runs.filter(run => run.pnl > 0).length,
        worstWeek: runs.length ? Math.min(...runs.map(run => run.pnl)) : null,
        maxWeeklyDrawdown: Math.max(0, ...runs.map(run => run.drawdown)),
        stops: runs.filter(run => run.stopped).length }];
    }));
    markets.push({ symbol, calibration, selected, controls, eligibleWeeks: eligible.length, summary,
      passed: !!selected && controls.length > 0 && controls.every(passes) });
  }
  console.log(JSON.stringify({ base, costs, minCycles, drawdownLimit, cashBaseline: 0, markets }, null, 2));
}

async function main([directory, flag, ...extra]) {
  const xrpEightStep = { ...fixedXrpProfile, steps: 8, stopLoss: 0.075 };
  const walletProfiles = [xrpEightStep.fillThroughBps, 25].map(fillThroughBps => ({ ...xrpEightStep, fillThroughBps }));
  const xrpMultiStudies = new Map([
    ['--xrp-stop', [0.05, xrpEightStep.stopLoss, base.stopLoss].map(stopLoss => ({ ...xrpEightStep, stopLoss }))],
    ['--xrp-regime', [xrpEightStep, { ...xrpEightStep, regime: true }]],
    ['--xrp-fills', [0, xrpEightStep.fillThroughBps, 25].map(fillThroughBps => ({ ...xrpEightStep, fillThroughBps }))],
    ['--xrp-wallet', walletProfiles],
    ['--xrp-linked-wallet', walletProfiles],
    ['--xrp-linked-halt', walletProfiles.flatMap(profile => [profile, { ...profile, accountHaltLimit: drawdownLimit }])],
    ['--xrp-intrabar-halt', walletProfiles.map(profile =>
      ({ ...profile, accountHaltLimit: drawdownLimit, intrabarAccountHalt: true }))],
    ['--xrp-linked-sides', ['long', 'short', 'neutral'].flatMap(direction =>
      walletProfiles.map(profile => ({ ...profile, direction })))],
    ['--xrp-costs', [xrpEightStep.fillThroughBps, 25].flatMap(fillThroughBps =>
      [costs.stress, 0.00175, 0.002, 0.0025, 0.003].map(stressMakerFee =>
        ({ ...xrpEightStep, fillThroughBps, stressMakerFee })))],
  ]);
  if (xrpMultiStudies.has(directory)) {
    if (!flag) throw Error('Для ' + directory + ' укажите один или несколько снимков XRPUSDT.');
    const linkAdjacent = ['--xrp-linked-wallet', '--xrp-linked-sides', '--xrp-linked-halt', '--xrp-intrabar-halt'].includes(directory);
    return compareXrpProfiles([flag, ...extra], xrpMultiStudies.get(directory), {
      carryWallet: directory === '--xrp-wallet' || linkAdjacent, linkAdjacent,
    });
  }
  const xrpStudies = new Map([
    ['--xrp-holdout', xrpHoldout],
    ['--xrp-settlement', xrpSettlement],
    ['--xrp-exposure', path => compareXrpProfiles([path],
      [15, 25, fixedXrpProfile.maxOpenNotional].map(maxOpenNotional => ({ ...fixedXrpProfile, maxOpenNotional })))],
    ['--xrp-density', path => compareXrpProfiles([path],
      [4, base.steps, 8].map(steps => ({ ...fixedXrpProfile, steps })))],
    ['--xrp-range', path => compareXrpProfiles([path],
      [0.05, fixedXrpProfile.quantile, 0.20].map(quantile => ({ ...fixedXrpProfile, steps: 8, quantile })))],
  ]);
  if (xrpStudies.has(directory)) {
    if (!flag || extra.length) throw Error('Для ' + directory + ' укажите путь к одному снимку XRPUSDT.');
    return xrpStudies.get(directory)(flag);
  }
  if (directory === '--pooled') return pooled([flag, ...extra].filter(Boolean));
  const guardStudy = flag === '--guards';
  const regime = flag === '--regime';
  const expanded = flag === '--expanded';
  const fills = flag === '--fills';
  const daily = flag === '--daily';
  const funding = flag === '--funding';
  const trend = flag === '--trend';
  const liquid = flag === '--liquid' || regime || expanded || trend || fills || daily || funding;
  if (!directory || extra.length || (flag !== undefined && !guardStudy && !liquid)) throw Error('Укажите каталог снимков Bybit и необязательный флаг --guards, --liquid, --regime, --expanded, --trend, --fills, --daily или --funding.');
  const markets = [];
  let commonStart;
  const universe = guardStudy ? ['ESPORTSUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'] :
    expanded ? expandedSymbols : trend || funding ? trendSymbols : daily ? dailySymbols : symbols;
  for (const symbol of universe) {
    const snapshot = JSON.parse(await readFile(join(directory, symbol + '.json'), 'utf8'));
    const { archive: history } = validateLinearReplay(snapshot.history);
    commonStart ??= history.start;
    if (history.symbol !== symbol || history.interval !== '5m' || history.start !== commonStart ||
        history.end - history.start !== 4 * weekMs) throw Error('Ожидаются четыре общие недели Bybit Linear с интервалом 5m.');
    if (guardStudy) {
      const variants = guards.map(mode => {
        const controls = [1, 2, 3].map(week => evaluate(snapshot, history, mode, week));
        return { mode, controls, passed: controls.every(passes) };
      });
      markets.push({ symbol, variants });
      continue;
    }
    if (daily) {
      const calibration = modes.map(mode => evaluateDaily(snapshot, history, mode, 1));
      const selected = calibration.filter(passes).sort((a, b) => b.stress.pnl - a.stress.pnl)[0] ?? null;
      const controls = selected ? [2, 3].map(week => evaluateDaily(snapshot, history, selected.mode, week)) : [];
      markets.push({ symbol, calibration, selected, controls, passed: controls.length === 2 && controls.every(passes) });
      continue;
    }
    if (trend || funding) {
      const pairs = [
        { direction: funding ? 'fundingCarry' : 'weeklyTrend', trailing: true },
        { direction: 'long', trailing: true },
        { direction: 'short', trailing: true },
        { direction: 'neutral', trailing: true },
      ].map(mode => ({ ...mode, quantile: 0.10, maxOpenNotional: 35, impulsePause: { range: 0.02, calmBars: 2 } }));
      const variants = pairs.map(mode => {
        const [calibration, ...controls] = [1, 2, 3].map(week => evaluate(snapshot, history, mode, week));
        return { mode, calibration, controls, passed: passes(calibration) && controls.every(passes) };
      });
      markets.push({ symbol, variants });
      continue;
    }
    const candidates = expanded ? liquidStudy.candidates.flatMap(mode => [mode, {
      ...mode, maxOpenNotional: 35, impulsePause: { range: 0.02, calmBars: 2 },
    }]) : liquid ? liquidStudy.candidates : modes;
    const calibration = candidates.map(mode => evaluate(snapshot, history, regime ? {
      ...mode, regime: true, maxOpenNotional: 35, impulsePause: { range: 0.02, calmBars: 2 },
    } : mode, 1));
    const selected = calibration.filter(passes).sort((a, b) => b.stress.pnl - a.stress.pnl)[0] ?? null;
    const controls = selected ? [2, 3].map(week => evaluate(snapshot, history, selected.mode, week)) : [];
    const fillStress = fills && selected ? [10, 25].map(fillThroughBps => ({
      fillThroughBps, controls: [2, 3].map(week => evaluate(snapshot, history, { ...selected.mode, fillThroughBps }, week)),
    })) : undefined;
    markets.push({ symbol, calibration, selected, controls, passed: controls.length === 2 && controls.every(passes), fillStress });
  }
  console.log(JSON.stringify({ base: daily ? { ...base, steps: 4, fillThroughBps: 10, maxOpenNotional: 35, impulsePause: { range: 0.02, calmBars: 2 } } : base, costs, minCycles, drawdownLimit, cashBaseline: 0, ...(regime ? { regime: { ...regimeLimits, maxOpenNotional: 35 } } : {}), ...(liquid ? { liquidity: { minTurnover: liquidStudy.minTurnover,
    maxSpreadBpsForPaper: liquidStudy.maxSpreadBpsForPaper, testedConfigurationsPerMarket: daily ? modes.length : trend || funding ? 4 : liquidStudy.candidates.length * (expanded ? 2 : 1) } } : {}), markets }, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
