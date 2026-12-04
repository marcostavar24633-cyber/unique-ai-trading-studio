import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeBybitCandles } from '../trading/candles.mjs';
import { advanceForward, createForward, entryDecisions, nextForwardTime } from '../trading/forward.mjs';
import { createPaper } from '../trading/paper.mjs';
import { lookback } from '../trading/strategies.mjs';
import { connectBybitMarket } from '../trading/bybit-ws.mjs';
import { createLiveTrades } from '../trading/live-trades.mjs';
import { createLiveEntryGate, entryFeedStatus } from '../trading/live-entry-gate.mjs';
import { acquirePaperLock } from './paper-lock.mjs';

const duration = 5 * 60 * 1000;
const pollInterval = 60 * 1000;
const requestLimit = 1000;
const symbol = 'ETHUSDT';
const publicKline = 'https://api.bybit.com/v5/market/kline';

function log(message, error = false) {
  (error ? console.error : console.log)(`${new Date().toISOString()} ${message}`);
}

async function readState(statePath) {
  let file;
  try {
    file = await open(statePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) throw new Error('Состояние должно храниться в обычном файле');
    const state = JSON.parse(await file.readFile('utf8'));
    if (state?.symbol !== symbol || state.interval !== '5') throw new Error('Файл состояния должен содержать сессию ETHUSDT 5m');
    if (state.config?.balance !== 50) throw new Error('Начальный баланс сессии должен быть 50 USDT');
    const validated = advanceForward(state, [], state.startedAt);
    const now = Date.now();
    if (state.startedAt > now || (state.lastTime !== null && state.lastTime + duration > now)) {
      throw new Error('Контрольная точка содержит будущие временные отметки');
    }
    return validated;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally {
    await file?.close();
  }
}

async function saveState(statePath, state) {
  const parent = dirname(statePath);
  const tempDir = await mkdtemp(join(parent, '.paper-forward-'));
  const tempPath = join(tempDir, 'state.json');
  try {
    const file = await open(tempPath, 'wx', 0o600);
    try {
      await file.writeFile(`${JSON.stringify(state)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tempPath, statePath);
    const directory = await open(parent, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function initializeState(statePath) {
  try {
    await lstat(statePath);
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  try {
    await lstat(statePath + '.health.json');
    throw new Error('Контрольная точка отсутствует, сохранённый статус указывает на прежнюю сессию');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const state = createForward({ symbol, interval: '5', strategy: 'base', startedAt: Date.now(), config: { balance: 50 } });
  await saveState(statePath, state);
  log(`Начата виртуальная сессия ${symbol} 5m, стратегия ${state.strategy}`);
}

async function inhibitEntries(statePath, state) {
  if (state.checkpoint.limits?.killSwitch) return state;
  try {
    await lstat(`${statePath}.halt`);
  } catch (error) {
    if (error.code === 'ENOENT') return state;
    throw error;
  }
  const paper = createPaper(state.config, state.checkpoint);
  paper.setKillSwitch(true);
  const halted = { ...state, checkpoint: paper.save() };
  await saveState(statePath, halted);
  log('Аварийный запрет на новые входы сохранён');
  return halted;
}

class BybitRateLimitError extends Error {
  constructor(message, retryAfter) {
    super(message);
    const seconds = /^\d+$/.test(retryAfter ?? '') ? Number(retryAfter) : null;
    const date = /^[A-Za-z]{3}, /.test(retryAfter ?? '') ? Date.parse(retryAfter) : NaN;
    const wait = seconds === null ? date - Date.now() : seconds * 1000;
    this.retryAfterMs = Number.isSafeInteger(wait) ? Math.max(0, wait) : 0;
  }
}

async function requestCandles(first, last, signal) {
  const url = new URL(publicKline);
  url.search = new URLSearchParams({
    category: 'spot', symbol, interval: '5', limit: String(requestLimit),
    start: String(first), end: String(last),
  });
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  const options = { signal: requestSignal, redirect: 'error' };
  let response = await fetch(url, options);
  if ([500, 502, 503, 504].includes(response.status) && !response.headers.has('retry-after')) {
    log(`Bybit Spot: HTTP ${response.status}, повтор запроса свечей`, true);
    await response.body?.cancel();
    await delay(500, undefined, { signal: requestSignal });
    response = await fetch(url, options);
  }
  if (response.status === 429) {
    void response.body?.cancel().catch(() => {});
    throw new BybitRateLimitError('Bybit Spot: HTTP 429', response.headers.get('Retry-After'));
  }
  if (!response.ok) throw new Error(`Bybit Spot: HTTP ${response.status}`);
  const data = await response.json();
  if (data?.retCode === 10006) {
    throw new BybitRateLimitError('Bybit Spot: превышен лимит запросов (10006)', response.headers.get('Retry-After'));
  }
  if (data?.retCode !== 0 || data.result?.symbol !== symbol || data.result?.category !== 'spot' ||
      !Array.isArray(data.result.list) || !Number.isSafeInteger(data.time)) {
    throw new Error('Bybit Spot: ответ со свечами не прошёл проверку');
  }
  if (data.time < last + duration) throw new Error('Bybit Spot ещё не закрыл последнюю запрошенную свечу');
  return normalizeBybitCandles(data.result.list).filter(([time]) => time >= first && time <= last);
}

// Process-local observation: a restart never authorizes historical entries.
function observeMarket() {
  const gate=createLiveEntryGate(), tape=createLiveTrades(symbol);
  let ready=false,bookAt=null,candleAt=null,subscribedAt=null;
  const snapshot=()=>({enabled:true,ready,bookAt,candleAt,subscribedAt,tapeAvailable:!!tape.summary()});
  const stream=connectBybitMarket({category:'spot',symbol,interval:'5',
    onStatus(status){
      if(status.state==='ready'){ready=true;return;}
      ready=false;bookAt=null;candleAt=null;subscribedAt=null;
      tape.reset();gate.reset();
      if(status.state==='subscribed')subscribedAt=Date.now();
      if(status.state==='unavailable')log('NO TRADE: '+status.reason,true);
    },
    onData(event){
      if(event.topic.startsWith('orderbook.'))bookAt=event.timestamp;
      else if(event.topic.startsWith('kline.'))candleAt=event.timestamp;
      else if(event.topic.startsWith('publicTrade.'))tape.ingest(event.data);
      gate.observe(snapshot());
    }
  });
  const timer=setInterval(()=>gate.observe(snapshot()),500);
  return {runId:randomUUID(),observedSince:gate.observedSince,snapshot,allows:time=>gate.allows(time,snapshot()),invalidate(){gate.reset();},close(){clearInterval(timer);stream.close();gate.reset();}};
}

async function poll(statePath, signal, observation, recordFetch, result) {
  let state = await readState(statePath);
  if (!state) throw new Error('Контрольная точка пропала во время работы');
  state = await inhibitEntries(statePath, state);
  const latest = Math.floor(Date.now() / duration) * duration - duration;
  let next = nextForwardTime(state);
  while (next <= latest && !signal.aborted) {
    const last = Math.min(latest, next + (requestLimit - lookback - 1) * duration);
    const rows = await requestCandles(next - lookback * duration, last, signal);
    if (signal.aborted) return;
    recordFetch();
    const closedBefore=state.checkpoint.journal.length;
    const entryBefore=state.checkpoint.position?.entryTime;
    state = await inhibitEntries(statePath, state);
    if(signal.aborted)return;
    const decisions = Object.fromEntries(entryDecisions.map(key => [key, 0]));
    state = advanceForward(state, rows, last + duration, {
      entryAllowed: time => observation?.allows(time) === true,
      onEntryDecision: decision => { decisions[decision]++; },
    });
    const blocked = decisions.marketDataBlocked;
    const source = !observation ? 'rest_only' : next !== latest ? 'catch_up' : blocked ? 'unconfirmed' : 'observed';
    const previous = state.continuousObservation;
    state.lastEntryObservation = {firstOpen:next,lastOpen:last,blocked,source,decisions};
    if(source==='observed'){
      const gateSince=observation.observedSince();
      const extendsWindow=previous?.runId===observation.runId&&previous.gateSince===gateSince&&
        previous.lastOpen===next-duration&&previous.firstOpen>=gateSince&&previous.firstOpen<=previous.lastOpen&&
        Number.isSafeInteger(previous.firstOpen)&&previous.firstOpen%duration===0;
      state.continuousObservation={runId:observation.runId,gateSince,firstOpen:extendsWindow?previous.firstOpen:next,lastOpen:next};
    }else{
      delete state.continuousObservation;
    }
    if(blocked)log(`NO TRADE: свечей без разрешения новых входов: ${blocked} (${source})`);
    if(previous && (source!=='observed' || previous.firstOpen!==state.continuousObservation.firstOpen)) {
      log(`Непрерывное наблюдение прервано: ${source==='observed' ? 'new_window' : source}`);
    }
    await saveState(statePath, state);
    result.processed+=(last-next)/duration+1;
    result.blocked+=blocked;
    if(state.checkpoint.journal.length>closedBefore)result.lastCycleOutcome='closed_trade';
    else if(result.lastCycleOutcome!=='closed_trade'&&state.checkpoint.position?.entryTime!==entryBefore){
      result.lastCycleOutcome='opened_position';
    }else if(result.lastCycleOutcome==='no_closed_bars'){
      result.lastCycleOutcome='processed_bars';
    }
    log(`Свечей обработано: ${(last - next) / duration + 1}; последняя: ${new Date(state.lastTime).toISOString()}; сделок: ${state.checkpoint.journal.length}`);
    next = nextForwardTime(state);
  }
}

async function main(args) {
  if (args.includes('--help') && args.length === 1) {
    console.log('node --use-env-proxy scripts/paper-forward.mjs [--once] /path/to/state.json');
    return;
  }
  const once = args[0] === '--once';
  const [path] = once ? args.slice(1) : args;
  if (!path || path.startsWith('-') || args.length !== (once ? 2 : 1)) {
    throw new Error('Укажите путь: node --use-env-proxy scripts/paper-forward.mjs [--once] /path/to/state.json');
  }
  const requested = resolve(path);
  const parent = dirname(requested);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const statePath = join(await realpath(parent), basename(requested));
  const lock = await acquirePaperLock(statePath);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let observation;
  let initialized = false;
  const status={version:1,startedAt:Date.now(),lastCycleSuccessAt:null,lastRestSuccessAt:null,
    lastFailureAt:null,failures:0,consecutiveFailures:0,processed:0,blocked:0,lastCycleOutcome:null};
  async function publishStatus(phase, retryAt = null){
    if(once)return;
    const updatedAt=Date.now();
    const ws=observation?.snapshot();
    try{
      await saveState(statePath+'.health.json',{
        ...status,phase,updatedAt,retryAt,streamReady:phase!=='stopped'&&ws?.ready===true,
        entryFeedStatus: ws && phase === 'running' ? entryFeedStatus(ws, updatedAt) : null,
      });
    }catch(error){
      log('Не удалось сохранить статус Paper Trading: '+error.message,true);
    }
  }
  try {
    await initializeState(statePath);
    initialized = true;
    if(!once)observation=observeMarket();
    await publishStatus('starting');
    let consecutiveRateLimits = 0;
    while (!controller.signal.aborted) {
      let waitMs = pollInterval;
      let retryAt = null;
      const result = { processed: 0, blocked: 0, lastCycleOutcome: 'no_closed_bars' };
      try {
        await poll(statePath,controller.signal,observation,
          ()=>{status.lastRestSuccessAt=Date.now();}, result);
        if(controller.signal.aborted)break;
        consecutiveRateLimits = 0;
        Object.assign(status,result,{lastCycleSuccessAt:Date.now(),consecutiveFailures:0});
        await publishStatus('running');
      } catch (error) {
        if (controller.signal.aborted) break;
        observation?.invalidate();
        if (once) throw error;
        status.failures++;
        status.consecutiveFailures++;
        status.lastFailureAt=Date.now();
        status.processed = result.processed;
        status.blocked = result.blocked;
        if (error instanceof BybitRateLimitError) {
          consecutiveRateLimits++;
          const backoff = Math.min(15 * pollInterval, pollInterval * 2 ** Math.min(consecutiveRateLimits, 4));
          waitMs = Math.max(backoff, error.retryAfterMs);
          retryAt = Math.min(Date.now() + waitMs, 8_640_000_000_000_000);
          log(`Следующий опрос Bybit через ${Math.ceil(waitMs / 1000)} с`);
        } else {
          consecutiveRateLimits = 0;
        }
        await publishStatus(retryAt === null ? 'poll_failed' : 'rate_limited', retryAt);
        log('NO TRADE: ошибка цикла Paper Trading: '+error.message, true);
      }
      if (once) break;
      try {
        for (let remaining = waitMs; remaining > 0 && !controller.signal.aborted;) {
          const chunk = Math.min(remaining, pollInterval);
          await delay(chunk, undefined, { signal: controller.signal });
          remaining -= chunk;
          if (remaining > 0 && !controller.signal.aborted) {
            await publishStatus('rate_limited', retryAt);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  } finally {
    observation?.close();
    if (initialized) await publishStatus('stopped');
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await lock.close();
  }
}

main(process.argv.slice(2)).catch(error => {
  log(error.message, true);
  process.exitCode = 1;
});
