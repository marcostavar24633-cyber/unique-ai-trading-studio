import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createPaper } from '../trading/paper.mjs';
import { advanceForward, nextForwardTime } from '../trading/forward.mjs';
import { tradeMetrics } from '../trading/trade-metrics.mjs';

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
    return {status,updatedAt:new Date(data.updatedAt).toISOString(),ageMs,lastCycleOutcome:data.lastCycleOutcome,
      streamReadyAtLastUpdate:ageMs<=180000&&data.streamReady&&status!=='stopped',
      ...(status === 'rate_limited' ? { retryAt: new Date(retryAt).toISOString() } : {}),
      ...Object.fromEntries(times.map(key=>[key,data[key]===null?null:new Date(data[key]).toISOString()])),
      ...Object.fromEntries(counters.map(key=>[key,data[key]]))};
  }catch(error){
    return {status:error.code==='ENOENT'?'unavailable':'invalid'};
  }finally{
    await file?.close();
  }
}

async function main(args) {
  const usage = 'node scripts/paper-status.mjs [--check] /path/to/state.json';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  const check = args[0] === '--check';
  const [path] = check ? args.slice(1) : args;
  if (!path || path.startsWith('--') || args.length !== (check ? 2 : 1)) {
    throw new Error(usage);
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
  const barMs = 5 * 60_000;
  const expected = nextForwardTime(state);
  const now = Date.now();
  if (state.startedAt > now || (state.lastTime !== null && state.lastTime + barMs > now)) {
    throw new Error('Контрольная точка содержит будущие временные отметки');
  }
  const backlog = Math.max(0, Math.floor((now - expected) / barMs));
  const runnerHealth = await readHealth(path);
  if (check) {
    const issues = [];
    if (runnerHealth.status !== 'running') issues.push(runnerHealth.status);
    if (runnerHealth.status === 'running' && !runnerHealth.streamReadyAtLastUpdate) {
      issues.push('stream_not_ready');
    }
    // A closed candle can wait for the next one-minute poll.
    if (now - (expected + barMs) > 90_000) issues.push('bars_overdue');
    console.log(JSON.stringify({ healthy: issues.length === 0, issues,
      runnerStatus: runnerHealth.status, closedBarsPending: backlog,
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
