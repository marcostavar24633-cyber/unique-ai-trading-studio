import { compareFixedStrategies } from '../trading/backtest.mjs';
import { defaults } from '../trading/paper.mjs';
import { normalizeBybitCandles, validateSnapshot } from '../trading/candles.mjs';
import { classifyRegime } from '../trading/market-regime.mjs';
import { lookback } from '../trading/strategies.mjs';
import { executionComponents, tradeMetrics } from '../trading/trade-metrics.mjs';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

async function fetchPage(url, symbol) {
 for(let attempt=1;attempt<=3;attempt++) {
  const response=await fetch(url,{signal:AbortSignal.timeout(20000),redirect:'error'});
  let waitMs=500*attempt;
  if(response.ok) {
   const page=await response.json();
   if(![10006,10016].includes(page?.retCode) || attempt===3) return page;
  } else {
   const error=Error(symbol+' Bybit HTTP '+response.status);
   if(attempt===3 || ![429,500,502,503,504].includes(response.status)) throw error;
   const retryAfter=response.headers.get('retry-after');
   if(retryAfter!==null) {
    const requestedMs=/^\d+$/.test(retryAfter) ? Number(retryAfter)*1000 : Date.parse(retryAfter)-Date.now();
    if(Number.isNaN(requestedMs) || requestedMs>10_000) throw error;
    waitMs=Math.max(waitMs,requestedMs);
   }
   await response.body?.cancel();
  }
  await delay(waitMs);
 }
}

function summarize(output,balance) {
 const summaries = new Map();
 for (const market of output) {
  for (const {strategy,windows} of market.results) {
   const summary = summaries.get(strategy) ?? {
    strategy, windows:0, positiveWindows:0, drawdownHaltedWindows:0,
    closedTrades:0, activeWindows:0, wins:0, realizedNetProfit:0, equityChangeSum:0, worstDrawdown:0,
   };
   for (const window of windows) {
    summary.windows++;
    if(window.equity>balance) summary.positiveWindows++;
    if(window.halted) summary.drawdownHaltedWindows++;
    summary.closedTrades+=window.trades;
    if(window.trades>0) summary.activeWindows++;
    summary.wins+=window.wins;
    summary.realizedNetProfit+=window.metrics.netProfit;
    summary.equityChangeSum+=window.equity-balance;
    summary.worstDrawdown=Math.max(summary.worstDrawdown,window.maxDrawdown);
   }
   summaries.set(strategy,summary);
  }
 }
 return [...summaries.values()].map(({equityChangeSum,wins,...row}) => ({
  ...row, meanEquityChange:equityChangeSum/row.windows,
  netProfitPerTrade:row.closedTrades ? row.realizedNetProfit/row.closedTrades : null,
  winRate:row.closedTrades ? wins/row.closedTrades : null,
 }));
}

const source = 'Bybit Spot';
const interval = '5m';
const duration = 300_000;
const diagnoseLosses = process.env.HISTORY_DIAGNOSE_LOSSES === '1';
const compareRewardRisk = process.env.HISTORY_COMPARE_REWARD_RISK === '1';
const rewardRiskSetting = process.env.HISTORY_MIN_REWARD_RISK;
const minRewardRisk = Number(rewardRiskSetting ?? 1);
if (!Number.isFinite(minRewardRisk) || minRewardRisk <= 0 || (rewardRiskSetting !== undefined && !compareRewardRisk)) {
 throw new RangeError('HISTORY_MIN_REWARD_RISK requires a positive ratio and HISTORY_COMPARE_REWARD_RISK=1');
}
const compareSignalIntervals = process.env.HISTORY_COMPARE_SIGNAL_INTERVALS === '1';
const lossDiagnostics = {};
const dataset = process.argv[3] ? JSON.parse(await readFile(process.argv[3],'utf8')) : null;
if (process.argv[3] && (dataset?.source !== source || dataset.interval !== interval)) throw Error('Invalid dataset metadata');
const snapshotPath = process.env.HISTORY_SNAPSHOT_OUT;
if (snapshotPath && dataset) throw Error('Snapshot export requires public API input');
const end = Number(process.argv[2] ?? 1796083199999);
if (!Number.isSafeInteger(end) || end <= 0 || end >= Date.now() || (end + 1) % duration !== 0) {
 throw new RangeError('Historical end must be the last millisecond of a closed 5m candle');
}
const stressCosts = process.env.HISTORY_STRESS_COSTS === '1';
const config = {
 ...defaults,balance:50,
 ...(stressCosts ? {fee:2*defaults.fee,slippage:3*defaults.slippage} : {}),
};
const output=[];
const filteredMarkets=[];
const slowerSignalMarkets=[];
const filtered15mMarkets=[];
let rejectedEntries=0,rejected15mEntries=0;
const rewardExceedsRisk=({qty,target,stop,cost},ratio=1)=>{
 const netAt=price=>price*qty*(1-config.slippage)*(1-config.fee);
 return netAt(target)-cost>ratio*(cost-netAt(stop));
};
const costScenarios = process.env.HISTORY_COMPARE_COSTS === '1' ? [
 {name:'fees-only', config:{...config,slippage:0}, markets:[]},
 {name:'slippage-only', config:{...config,fee:0}, markets:[]},
 {name:'no-costs', config:{...config,fee:0,slippage:0}, markets:[]},
] : [];
function compareFilteredMarket(rows,results,signal15m=false) {
  let rejectedEntries=0;
  const filtered=compareFixedStrategies(rows,config,{signal15m,approveEntry:order=>{
   const approved=rewardExceedsRisk(order,minRewardRisk);
   if(!approved) rejectedEntries++;
   return approved;
  }});
  const compared=filtered.map(({strategy,windows},strategyIndex)=>({
   strategy,windows:windows.map((window,windowIndex)=>{
    const baseline=results[strategyIndex].windows[windowIndex];
    return {
     ...window,
     from:new Date(rows[window.start][0]).toISOString(),
     through:new Date(rows[window.end-1][0]+duration).toISOString(),
     equityDeltaVsBaseline:window.equity-baseline.equity,
     equityDeltaVsCash:window.equity-config.balance,
    };
   }),
  }));
  return {rejectedEntries,results:compared};
}

const count=Number(process.env.HISTORY_CANDLES ?? 1000);
if(!Number.isSafeInteger(count)||count<1000||count>25920) throw Error('Invalid history length');
if (process.env.HISTORY_SOURCE && process.env.HISTORY_SOURCE !== 'bybit') throw Error('Only Bybit is permitted');
if (dataset && ((dataset.end !== undefined && dataset.end !== end) ||
    (dataset.count !== undefined && dataset.count !== count))) throw Error('Dataset range mismatch');
const responses = {};
const fingerprints = {};
for (const symbol of ['BTCUSDT','ETHUSDT','SOLUSDT']) {
 const url=new URL('https://api.bybit.com/v5/market/kline');
 url.search=new URLSearchParams({category:'spot',symbol,interval:'5',limit:'1000',end:String(end)});
 let body;
 if (dataset) { body = dataset.responses?.[symbol]; } else {
 const combined=[];
 for(let cursor=end;combined.length<count;) {
 url.searchParams.set('end',String(cursor));
 const limit=Math.min(1000,count-combined.length);
 url.searchParams.set('limit',String(limit));
 const page=await fetchPage(url,symbol);
 if(page?.retCode!==0 || page.result?.symbol!==symbol || page.result?.category!=='spot' || !Array.isArray(page.result.list) || !page.result.list.length) throw Error(`${symbol} invalid Bybit page at ${cursor} (retCode ${page?.retCode ?? 'missing'})`);
 if(page.result.list.length>limit) throw Error(`${symbol} Bybit page exceeds requested limit at ${cursor}`);
 const normalized=validateSnapshot(normalizeBybitCandles(page.result.list),duration,cursor+1,1);
 combined.push(...page.result.list);
 cursor=normalized[0][0]-1;
 if(combined.length<count) await delay(150);
 }
 body={retCode:0,result:{symbol,category:'spot',list:combined}};
 }
 if(body?.retCode!==0 || body.result?.symbol!==symbol || body.result?.category!=='spot' || !Array.isArray(body.result.list)) throw Error('Invalid response');
 const rows=body.result.list.map(r=>r.slice(0,6).map(Number)).filter(r=>r[0]+duration<=end+1).sort((a,b)=>a[0]-b[0]);
 if(rows.length!==count) throw Error('Incomplete history');
 validateSnapshot(rows,duration,end+1,count);
 const results=compareFixedStrategies(rows,config,{includeJournal:diagnoseLosses});
 if(diagnoseLosses) {
  const regimes=new Map();
  const entryRegime=time=>{
   if(!regimes.has(time)) {
    const index=(time-rows[0][0])/duration;
    const state=classifyRegime(rows.slice(Math.max(0,index-lookback),index),{duration,cutoff:time});
    regimes.set(time,state.available ? state.regime+'/'+state.volatility : 'unavailable');
   }
   return regimes.get(time);
  };
  lossDiagnostics[symbol]=results.map(({strategy,windows})=>{
   const groups=new Map();
   const sameBar=[];
   const ambiguousStops=[];
   let targetRewardNotAboveStopRisk=0;
   for(const window of windows) {
    for(const trade of window.journal) {
     const [ ,open,high,low]=rows[(trade.exitTime-rows[0][0])/duration];
     if(trade.exitTime===trade.entryTime) sameBar.push(trade);
     if(trade.reason==='Стоп'&&open>trade.stop&&open<trade.target&&low<=trade.stop&&high>=trade.target) {
      ambiguousStops.push(trade);
     }
     if(!rewardExceedsRisk(trade)) targetRewardNotAboveStopRisk++;
     const regime=entryRegime(trade.entryTime);
     const key=JSON.stringify([trade.reason,regime]);
     if(!groups.has(key)) groups.set(key,{reason:trade.reason,regime,trades:[]});
     groups.get(key).trades.push(trade);
    }
    delete window.journal;
   }
   return {strategy,execution:{
    sameBarExits:sameBar.length,sameBarNetProfit:tradeMetrics(sameBar).netProfit,
    ambiguousStops:ambiguousStops.length,ambiguousStopNetProfit:tradeMetrics(ambiguousStops).netProfit,
    targetRewardNotAboveStopRisk,
   },groups:[...groups.values()].map(({reason,regime,trades})=>{
    const {netProfit,winRate}=tradeMetrics(trades);
    const components={grossPnl:0,fees:0,slippage:0,grossPositiveNetNonPositive:0};
    for (const trade of trades) {
     const {grossPnl,fees,slippage}=executionComponents(trade,config);
     components.grossPnl+=grossPnl;
     components.fees+=fees;
     components.slippage+=slippage;
     if(grossPnl>0&&trade.pnl<=0) components.grossPositiveNetNonPositive++;
    }
    return {reason,regime,closedTrades:trades.length,netProfit,winRate,components};
   })};
  });
 }
 output.push({symbol,first:rows[0][0],last:rows.at(-1)[0],results});
 if(compareSignalIntervals) {
  slowerSignalMarkets.push({symbol,results:compareFixedStrategies(rows,config,{signal15m:true})});
 }
 if(compareRewardRisk) {
  const market=compareFilteredMarket(rows,results);
  rejectedEntries+=market.rejectedEntries;
  filteredMarkets.push({symbol,results:market.results});
  if(compareSignalIntervals) {
   const slower=compareFilteredMarket(rows,slowerSignalMarkets.at(-1).results,true);
   rejected15mEntries+=slower.rejectedEntries;
   filtered15mMarkets.push({symbol,results:slower.results});
  }
 }
 for (const scenario of costScenarios) {
  scenario.markets.push({results:compareFixedStrategies(rows,scenario.config)});
 }
 fingerprints[symbol] = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 if (snapshotPath) responses[symbol] = body;
}
if (snapshotPath) await writeFile(snapshotPath, JSON.stringify({source,interval,end,count,responses})+'\n', {flag:'wx'});
const summary = summarize(output,config.balance);
const costSensitivity = costScenarios.map(({name,config,markets}) => ({
 name, fee:config.fee, slippage:config.slippage, summary:summarize(markets,config.balance),
}));
console.log(JSON.stringify({
 end,count,source,input:dataset?'file':'public API',fingerprints,config,summary,output,
 ...(costSensitivity.length ? {costSensitivity} : {}),
 ...(diagnoseLosses ? {lossDiagnostics} : {}),
 ...(compareSignalIntervals ? {signalIntervalComparison:{
  signalMinutes:15,executionMinutes:5,summary:summarize(slowerSignalMarkets,config.balance),output:slowerSignalMarkets,
 }} : {}),
 ...(compareRewardRisk ? {rewardRiskFilter:{
  minRewardRisk,
  rejectedEntries,summary:summarize(filteredMarkets,config.balance),output:filteredMarkets,
  ...(compareSignalIntervals ? {signals15m:{
   rejectedEntries:rejected15mEntries,summary:summarize(filtered15mMarkets,config.balance),output:filtered15mMarkets,
  }} : {}),
 }} : {}),
},null,2));
