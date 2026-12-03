import {validateHistory} from './candles.mjs';

const base = process.env.BYBIT_PUBLIC_BASE ?? 'https://api.bybit.com';

export async function request(endpoint, params) {
  const url = new URL('/v5/market/' + endpoint, base);
  url.search = new URLSearchParams({category:'linear', ...params});
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = await response.json();
      if (data.retCode !== 0) throw Error(data.retCode + ' ' + data.retMsg);
      return data.result;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 600 * 2 ** attempt));
    }
  }
}

export async function candles(endpoint, symbol, interval, from, to) {
  const step = interval * 60000;
  const rows = [];
  const isTradeCandle = endpoint==='kline';
  const columns = isTradeCandle ? 7 : 5;
  for (let cursor = to - 1; cursor >= from;) {
    const result = await request(endpoint, {symbol, interval, start:from, end:cursor, limit:1000});
    if (result.symbol !== symbol || !Array.isArray(result.list)) throw Error('Invalid candle page');
    const page = result.list.map(raw => {
      if (!Array.isArray(raw) || raw.length!==columns) throw Error('Invalid candle columns');
      return raw.map(value => {
        if (typeof value==='number' || (typeof value==='string' && value.trim()!=='')) return Number(value);
        return NaN;
      });
    }).sort((a,b) => a[0]-b[0]);
    if (!page.length) break;
    validateHistory(page.map(row => isTradeCandle ? row.slice(0,6) : [...row,0]));
    if (page.some(row => row[0]<from || row[0]>cursor || row[0]%step || row[0]+step>to ||
        (isTradeCandle && (!Number.isFinite(row[6]) || row[6]<0)))) {
      throw Error('Invalid candle data');
    }
    rows.unshift(...page);
    cursor = page[0][0]-1;
  }
  return rows;
}


export async function pumpFundingHistory(symbol, from, to) {
  const limit = 200;
  const interval = 300000;
  const events = [];
  for (let cursor = to-1; cursor>=from;) {
    const {list} = await request('funding/history',{symbol,startTime:from,endTime:cursor,limit});
    if (!Array.isArray(list) || list.length>limit) throw Error('Invalid funding page: '+symbol);
    const seen = new Set();
    const page = list.map(event=>{
      const rawTime = event?.fundingRateTimestamp;
      const rawRate = event?.fundingRate;
      const time = typeof rawTime==='string' && /^\d+$/.test(rawTime) ? Number(rawTime) : NaN;
      const rate = typeof rawRate==='string' && rawRate.trim()!=='' ? Number(rawRate) : NaN;
      if (event?.symbol!==symbol || !Number.isSafeInteger(time) || time<from || time>cursor ||
          time%interval || !Number.isFinite(rate) || seen.has(time)) {
        throw Error('Invalid or duplicate funding event: '+symbol);
      }
      seen.add(time);
      return [time,rate];
    });
    events.push(...page);
    if (page.length<limit) break;
    cursor = Math.min(...seen)-1;
  }
  return events.sort((a,b)=>a[0]-b[0]);
}

// Ticker metadata describes the current schedule, so check only the latest implied settlement.
export async function assertLatestPumpFunding(symbol, from, to, events) {
  const {list} = await request('tickers',{symbol});
  const ticker = list?.find(row=>row.symbol===symbol);
  const next = Number(ticker?.nextFundingTime);
  const interval = Number(ticker?.fundingIntervalHour)*3600000;
  if (!Number.isSafeInteger(next) || next<to || next%300000 ||
      !Number.isSafeInteger(interval) || interval<=0 || interval%300000) {
    throw Error('Invalid funding schedule: '+symbol);
  }
  const settlement = next-interval;
  if (settlement>=from && settlement<to && !events.some(([time])=>time===settlement)) {
    throw Error('Missing latest funding settlement: '+symbol+' '+new Date(settlement).toISOString());
  }
}
