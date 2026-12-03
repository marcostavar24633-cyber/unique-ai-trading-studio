import {readFile} from 'node:fs/promises';
import {readPumpPaperCheckpoint} from '../trading/pump-paper-session.mjs';
import {parseArgs} from 'node:util';
import {tradeMetrics} from '../trading/trade-metrics.mjs';
import {pumpMonitorCutoff,pumpTradingDay,STEP} from '../trading/pump-pullback.mjs';

function monitorStatus(saved,cutoff) {
  const expected=pumpMonitorCutoff(Date.now());
  const lagCandles=(expected-cutoff)/STEP;
  const errors=saved.errors ?? [];
  const lastError=errors.at(-1);
  return {
    freshness:lagCandles<0?'ahead':lagCandles>0?'stale':'current',
    expectedAsOf:new Date(expected).toISOString(),
    lagCandles,
    entriesPaused:saved.entriesPaused ?? null,
    staleEntriesSkipped:saved.staleEntriesSkipped ?? 0,
    scanErrors:errors.length,
    lastHourlyScan:saved.lastHourlyScan ?? null,
    lastCycleError:saved.lastCycleError ?? null,
    lastScanError:lastError?{...lastError,at:new Date(lastError.time).toISOString()}:null,
  };
}

try {
  const {positionals,values}=parseArgs({
    allowPositionals:true,options:{journal:{type:'boolean'},trades:{type:'boolean'},health:{type:'boolean'},day:{type:'string'},from:{type:'string'},to:{type:'string'}},
  });
  const [path]=positionals;
  const hasRange=values.from!==undefined || values.to!==undefined;
  if (positionals.length!==1 || (values.health && (values.journal || values.trades)) || (values.journal && values.trades) ||
      (values.day!==undefined && !values.journal && !values.trades) ||
      (hasRange && (!values.trades || values.day!==undefined || !values.from || !values.to))) {
    throw Error('Использование: node scripts/paper-pump-status.mjs ФАЙЛ [--journal|--trades|--health] [--day ГГГГ-ММ-ДД | --from ГГГГ-ММ-ДД --to ГГГГ-ММ-ДД]');
  }
  const requestedDay=values.day;
  for (const date of [requestedDay,values.from,values.to].filter(value=>value!==undefined)) {
    const time=Date.parse(date+'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==date) {
      throw Error('Укажите календарную дату в формате ГГГГ-ММ-ДД');
    }
  }
  if (hasRange && values.from>values.to) throw Error('Начальная дата должна быть не позже конечной');
  const saved=JSON.parse(await readFile(path,'utf8'));
  if (values.health && !Object.hasOwn(saved,'paper')) {
    throw Error('Для --health нужен файл состояния бумажного наблюдателя');
  }
  if (saved.paper===null && (values.health || (saved.lastCycleError && !values.journal && !values.trades))) {
    if (values.health) process.exitCode=2;
    console.log(JSON.stringify({asOf:null,monitor:{freshness:'uninitialized',
      lastCycleError:saved.lastCycleError ?? null}},null,2));
  } else {
    const {cutoff,variant,journal,result}=readPumpPaperCheckpoint(saved.paper ?? saved);
    const day=pumpTradingDay(cutoff);
    const reportDay=requestedDay ?? day;
    const asOf=new Date(cutoff).toISOString();
    const monitor=saved.paper && !values.trades && !values.journal ? monitorStatus(saved,cutoff) : undefined;
    if (values.health) {
      console.log(JSON.stringify({asOf,monitor},null,2));
      if (monitor.freshness!=='current' || monitor.lastCycleError ||
          monitor.lastHourlyScan?.failedSymbols.length>0) process.exitCode=2;
    } else if (values.trades) {
      const from=values.from ?? reportDay;
      const to=values.to ?? reportDay;
      const byDay=new Map();
      const trades=[];
      for (const trade of result.trades) {
        const exitDay=pumpTradingDay(trade.exitTime);
        if (exitDay<from || exitDay>to) continue;
        trades.push(trade);
        if (!byDay.has(exitDay)) byDay.set(exitDay,[]);
        byDay.get(exitDay).push(trade);
      }
      const settled=trades.filter(trade=>trade.reason!=='censored');
      const metrics=tradeMetrics(settled);
      const period=hasRange ? {fromBaku:from,toBaku:to,
        days:[...byDay.keys()].sort().map(dayBaku=>{
          const dayTrades=byDay.get(dayBaku);
          const closed=dayTrades.filter(trade=>trade.reason!=='censored');
          return {dayBaku,closedTrades:closed.length,censoredTrades:dayTrades.length-closed.length,
            netPnlUsdt:tradeMetrics(closed).netProfit};
        })} : {dayBaku:reportDay};
      console.log(JSON.stringify({asOf,...period,closedTrades:settled.length,
        censoredTrades:trades.length-settled.length,netPnlUsdt:metrics.netProfit,winRate:metrics.winRate,
        profitFactor:metrics.profitFactor,trades:settled.map(trade=>({...trade,
          entryTime:new Date(trade.entryTime).toISOString(),exitTime:new Date(trade.exitTime).toISOString(),
          durationMinutes:(trade.exitTime-trade.entryTime)/60000,
        }))},null,2));
    } else if (values.journal) {
      const clock=new Intl.DateTimeFormat('en-GB',{
        timeZone:'Asia/Baku',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
      });
      const events=journal.filter(event=>pumpTradingDay(event.time)===reportDay)
        .map(event=>({...event,timeBaku:clock.format(event.time)}));
      console.log(JSON.stringify({asOf,dayBaku:reportDay,events},null,2));
    } else {
      const entriesToday=journal.filter(e=>e.state==='LONG' && pumpTradingDay(e.time)===day).length;
      const dailyLimit=variant.maxEntriesPerDay ?? null;
      const rejectedEntries=journal.filter(e=>e.state==='ENTRY REJECTED');
      const rejectedTodayByReason={};
      for (const event of rejectedEntries) {
        if (pumpTradingDay(event.time)===day) {
          rejectedTodayByReason[event.reason]=(rejectedTodayByReason[event.reason]??0)+1;
        }
      }
      const positions=result.open.map(p=>{
        const trailingActive=Number.isFinite(variant.activation) && p.peak>=p.entry*(1+variant.activation);
        const timeoutPending=journal.some(e=>e.state==='TIMEOUT PENDING' && e.symbol===p.symbol &&
          e.impulse===p.impulse && e.time>=p.entryTime);
        const deadline=variant.activationTimeout && !trailingActive ?
          new Date(p.entryTime+variant.activationTimeout).toISOString() : null;
        return {...p,trailingActive,timeoutPending,deadline};
      });
      const sessionLossLimit=variant.sessionLossLimit===undefined ? undefined : {
        fraction:variant.sessionLossLimit,
        equityFloorUsdt:result.starting*(1-variant.sessionLossLimit),
        triggered:journal.find(e=>e.state==='SESSION LOSS LIMIT')??null,
      };
      console.log(JSON.stringify({asOf,monitor,dayBaku:day,entriesToday,dailyLimit,sessionLossLimit,
        remainingToday:dailyLimit===null?null:Math.max(0,dailyLimit-entriesToday),
        cashUsdt:result.cash,equityUsdt:result.cash+positions.reduce((sum,p)=>sum+p.qty*(p.mark-p.entry),0),
        closedTrades:result.trades.filter(t=>t.reason!=='censored').length,
        censoredTrades:result.trades.filter(t=>t.reason==='censored').length,positions,
        logRejectedEntries:variant.logRejectedEntries===true,rejectedTodayByReason,
        lastRejectedEntry:rejectedEntries.at(-1)??null,
        lastExit:journal.findLast(e=>e.state==='EXIT')??null},null,2));
    }
  }
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
