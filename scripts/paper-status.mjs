import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createPaper } from '../trading/paper.mjs';
import { advanceForward, nextForwardTime } from '../trading/forward.mjs';
import { tradeMetrics } from '../trading/trade-metrics.mjs';

function csvCell(value) {
  if (typeof value !== 'string') return String(value);
  const text = /^[\t\r\n]|^\s*[=+\-@]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

async function main(args) {
  const includeJournal = args[0] === '--journal';
  const journalCsv = args[0] === '--journal-csv';
  const [path, ...extra] = includeJournal || journalCsv ? args.slice(1) : args;
  if (!path || path.startsWith('-') || extra.length) {
    throw new Error('Укажите путь: node scripts/paper-status.mjs [--journal|--journal-csv] /path/to/state.json');
  }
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
  if (journalCsv) {
    const header = 'symbol,side,entry_time_utc,exit_time_utc,entry_price,exit_price,quantity,pnl_usdt,reason';
    const rows = journal.map(trade => [state.symbol, trade.side ?? 'long', iso(trade.entryTime), iso(trade.exitTime),
      trade.entry, trade.exitPrice, trade.qty, trade.pnl, trade.reason].map(csvCell).join(','));
    process.stdout.write([header, ...rows, ''].join('\r\n'));
    return;
  }
  console.log(JSON.stringify({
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
    ...(includeJournal ? { journal } : {}),
  }, null, 2));
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
