export const HOUR = 3600000;
export const STEP = 300000;
export const FIB = [0.236, 0.382, 0.5, 0.618, 0.786];
export const DAY = 24 * HOUR;
export const MIN_TURNOVER = 5_000_000;

export function detectImpulses(rows, start, rolling = false, minTurnover = MIN_TURNOVER) {
  const step = rolling ? STEP : HOUR;
  const length = HOUR / step;
  const liquidityBars = DAY / step;
  const events = [];
  let previousEnd = -Infinity;
  let turnover = 0;
  let contiguous = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    contiguous = i && row[0] - rows[i-1][0] === step ? contiguous + 1 : 1;
    if (i >= length) turnover += rows[i-length][6] || 0;
    if (i >= length + liquidityBars) turnover -= rows[i-length-liquidityBars][6] || 0;
    const time = row[0] + step;
    if (time < start || contiguous < length + liquidityBars || turnover < minTurnover) continue;
    const window = rows.slice(i-length+1,i+1);
    const base = window[0][1];
    if (row[4] < base * 1.1) continue;
    const overlaps = window[0][0] <= previousEnd;
    previousEnd = time;
    if (overlaps) continue;
    events.push({time,base,peak:Math.max(...window.map(bar => bar[2])),turnover,gain:row[4]/base-1});
  }
  return events;
}

export function depth(event, low) {
  return (event.peak - low) / (event.peak - event.base);
}

export function confirmPullback(event, bars, level, retest = false) {
  let deepest = 0;
  let breakout;
  for (let i = 0; i + 1 < bars.length; i++) {
    const bar = bars[i];
    if (bar[0] >= event.time + DAY) break;
    if (i && bar[0] !== bars[i-1][0] + STEP) break;
    deepest = Math.max(deepest,depth(event,bar[3]));
    if (deepest >= 1 || bar[2] > event.peak) break;
    if (bars[i+1][0] !== bar[0]+STEP) break;
    if (breakout) {
      if (i-breakout.index>6 || bar[4]<=breakout.price) break;
      if (bar[3]<=breakout.price) {
        return {signalTime:bar[0]+STEP,depth:deepest,index:i+1};
      }
    } else if (i && deepest >= level && bar[4] > bars[i-1][2] && bar[4] > bar[1]) {
      if (!retest) return {signalTime:bar[0]+STEP,depth:deepest,index:i+1};
      breakout = {index:i,price:bars[i-1][2]};
    }
  }
  return null;
}

export function trailAfterClose(position, high, variant) {
  const peak = Math.max(position.peak,high);
  const active = peak >= position.entry * (1 + (variant.activation ?? Infinity));
  const next = variant.atrMultiple ? peak - position.atr * variant.atrMultiple : peak * (1 - variant.distance);
  return {peak,stop:active && Number.isFinite(next) ? Math.max(position.stop,next) : position.stop};
}

export function marginAccount(cash, positions) {
  let equity = cash, maintenance = 0, initial = 0;
  for (const p of positions) {
    equity += p.qty * (p.mark - p.entry);
    const value = p.qty * p.mark;
    const tier = p.tiers?.find(t => value <= t.limit) ?? p.tiers?.at(-1);
    maintenance += Math.max(0,value * (tier?.rate ?? p.mmr) - (tier?.deduction ?? 0)) + value * p.fee;
    initial += p.qty * p.entry / 5;
  }
  return {equity,maintenance,initial,available:equity-initial,liquidated:positions.length > 0 && equity <= maintenance};
}

const bakuCalendar = new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Asia/Baku',year:'numeric',month:'2-digit',day:'2-digit',
});

export function pumpTradingDay(time) {
  return bakuCalendar.format(time);
}

// Allow Bybit time to publish the closed M5 before requesting it.
export function pumpMonitorCutoff(now) {
  return Math.floor((now-20_000)/STEP)*STEP;
}
