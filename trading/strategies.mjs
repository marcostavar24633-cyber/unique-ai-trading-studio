import { technical, strength } from './analytics.mjs';
import { bollingerBands } from './indicators.mjs';

export const strategies = Object.freeze({
  base: 'Пробой без фильтра',
  adx: 'Пробой с ADX ≥ 25',
  force: 'Пробой с Force > 0',
  mfi: 'Пробой с MFI 50–80',
  all: 'Пробой со всеми фильтрами',
  pullback: 'Возврат выше EMA 20',
  meanReversion: 'Возврат внутрь полос Боллинджера',
  volumeBreakout: 'Пробой с подтверждением объёмом',
});

export const warmup = 50;
export const lookback = 300;

export function setupTrade(rows, strategy = 'base') {
  if (!Object.hasOwn(strategies, strategy)) throw new RangeError('Неизвестная стратегия');
  if (!Array.isArray(rows) || rows.length < warmup) return null;
  if (rows.some((r,i) => !Array.isArray(r) || r.length < 6 || !r.slice(0,6).every(Number.isFinite) || r[0] < 0 || (i > 0 && r[0] <= rows[i-1][0]) || r[3] <= 0 || r[2] < Math.max(r[1],r[4]) || r[3] > Math.min(r[1],r[4]) || r[5] < 0)) return null;
  const price = rows.at(-1)[4];
  if (strategy === 'meanReversion') {
    const closes = rows.slice(-21).map(row => row[4]);
    const previousBands = bollingerBands(closes.slice(0, -1));
    const bands = bollingerBands(closes);
    if (!(closes.at(-2) < previousBands.lower && price >= bands.lower && price < bands.middle)) return null;
  } else if (strategy !== 'pullback') {
    const previous = rows.slice(-21, -1);
    const resistance = Math.max(...previous.map(row => row[2]));
    if (price <= resistance) return null;
    if (strategy === 'volumeBreakout') {
      const average = previous.reduce((total, row) => total + row[5], 0) / previous.length;
      if (!(average > 0 && rows.at(-1)[5] >= 1.5 * average)) return null;
    }
  }
  const { atr, e20, e50 } = technical(rows);
  if (!(atr > 0)) return null;
  if (strategy !== 'meanReversion' && !(e20 > e50 && price > e20)) return null;

  if (strategy === 'pullback' && rows.at(-2)[4] > technical(rows.slice(0, -1)).e20) return null;
  if (strategy === 'adx' || strategy === 'force' || strategy === 'mfi' || strategy === 'all') {
    const { adx, force, mfi } = strength(rows);
    if ((strategy === 'adx' || strategy === 'all') && !(adx >= 25)) return null;
    if ((strategy === 'force' || strategy === 'all') && !(force > 0)) return null;
    if ((strategy === 'mfi' || strategy === 'all') && !(mfi >= 50 && mfi <= 80)) return null;
  }
  const risk = 1.5 * atr;
  const stop = price - risk, target = price + 2 * risk;
  if (!(risk > 0 && stop > 0 && stop < price && target > price) || ![risk, stop, target].every(Number.isFinite)) return null;
  return { price, stop, target, risk };
}

 // Short signals are opt-in; existing spot callers remain long-only.
export function setupShort(rows, strategy = 'base') {
  if (!Object.hasOwn(strategies, strategy)) throw new RangeError('Неизвестная стратегия');
  if (!Array.isArray(rows) || rows.length < warmup) return null;
  if (rows.some((r,i) => !Array.isArray(r) || r.length < 6 || !r.slice(0,6).every(Number.isFinite) || r[0] < 0 || (i > 0 && r[0] <= rows[i-1][0]) || r[3] <= 0 || r[2] < Math.max(r[1],r[4]) || r[3] > Math.min(r[1],r[4]) || r[5] < 0)) return null;
  const price = rows.at(-1)[4];
  const {atr,e20,e50}=technical(rows);
  if (!(atr>0)) return null;
  if (strategy === 'meanReversion') {
    const closes=rows.slice(-21).map(r=>r[4]);
    const prev=bollingerBands(closes.slice(0,-1)), bands=bollingerBands(closes);
    if (!(closes.at(-2)>prev.upper && price<=bands.upper && price>bands.middle)) return null;
  } else {
    if (!(e20<e50 && price<e20)) return null;
    if (strategy==='pullback') {
      if (rows.at(-2)[4]<technical(rows.slice(0,-1)).e20) return null;
    } else {
      const previous=rows.slice(-21,-1);
      if (price>=Math.min(...previous.map(r=>r[3]))) return null;
      if (strategy==='volumeBreakout') {
        const average=previous.reduce((sum,r)=>sum+r[5],0)/previous.length;
        if (!(average>0 && rows.at(-1)[5]>=1.5*average)) return null;
      }
    }
  }
  if (['adx','force','mfi','all'].includes(strategy)) {
    const {adx,force,mfi}=strength(rows);
    if (['adx','all'].includes(strategy)&&!(adx>=25)) return null;
    if (['force','all'].includes(strategy)&&!(force<0)) return null;
    if (['mfi','all'].includes(strategy)&&!(mfi>=20&&mfi<=50)) return null;
  }
  const risk=1.5*atr, stop=price+risk,target=price-2*risk;
  if (![risk,stop,target].every(Number.isFinite)||!(target>0&&target<price&&stop>price)) return null;
  return {side:'short',price,stop,target,risk};
}
