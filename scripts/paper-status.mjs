import { readFile } from 'node:fs/promises';
import { createPaper } from '../trading/paper.mjs';
import { nextForwardTime } from '../trading/forward.mjs';
import { tradeMetrics } from '../trading/trade-metrics.mjs';

async function main(path) {
  if (!path) throw new Error('Укажите путь к сохранённой виртуальной сессии');
  const state = JSON.parse(await readFile(path, 'utf8'));
  const engine = createPaper(state.config, state.checkpoint);
  const account = engine.snapshot();
  const journal = engine.journal();
  const metrics = tradeMetrics(journal);
  const lastClosedTrade = journal.at(-1) ?? null;
  const barMs = 5 * 60_000;
  const expected = nextForwardTime(state);
  const now = Date.now();
  const backlog = Math.max(0, Math.floor((now - expected) / barMs));
  const lastProcessedBarAgeMs = state.lastTime === null ? null : Math.max(0, now - (state.lastTime + barMs));
  const iso = time => new Date(time).toISOString();
  console.log(JSON.stringify({
    mode: 'paper', symbol: state.symbol, strategy: state.strategy, interval: state.interval,
    startedAt: iso(state.startedAt), lastBarOpen: state.lastTime === null ? null : iso(state.lastTime),
    nextBarClose: iso(expected + barMs), closedBarsPending: backlog,
    lastProcessedBarAgeMs,
    processedDataFreshness: state.lastTime === null ? 'waiting_for_first_bar' : backlog === 0 ? 'up_to_date' : 'behind',
    equity: account.equity, cash: account.cash, position: account.position,
    trades: account.trades, lastClosedTrade, realizedNetProfit: metrics.netProfit, fees: account.fees,
    maxDrawdown: account.maxDrawdown, dailyHalted: account.dailyHalted,
    weeklyHalted: account.weeklyHalted, drawdownHalted: account.halted,
    killSwitch: account.killSwitch,
  }, null, 2));
}
main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
