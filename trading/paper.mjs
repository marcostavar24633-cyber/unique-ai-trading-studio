import {trailAfterClose} from './pump-pullback.mjs';
import { protectiveStop } from './protective-stop.mjs';
import { isolatedMargin } from './margin.mjs';
import { fundingCashflow } from './funding.mjs';
import { sizeLong, sizeShort, validateConfig } from './risk.mjs';

export const defaults = Object.freeze({
  balance: 10000, fee: .001, slippage: .0005, risk: .005, exposure: 1, drawdown: .05, dailyLoss: .01, weeklyLoss: .03,
});

const dayMs = 86400000;
const dayOf = time => Math.floor(time / dayMs);
// 1970-01-01 was Thursday. Offset three days for Monday-based weeks.
const weekOf = time => Math.floor((dayOf(time) + 3) / 7);
const lossFrom = (start, equity) => start > 0 ? Math.max(0, (start - equity) / start) : 0;

function validLimits(limits) {
  return limits && ['dayStart', 'weekStart'].every(key => Number.isFinite(limits[key]) && limits[key] >= 0) &&
    ['dailyHalted', 'weeklyHalted', 'killSwitch'].every(key => typeof limits[key] === 'boolean');
}

function validPosition(position, lastTime) {
  return ['entry', 'stop', 'target', 'qty', 'cost'].every(key =>
    Number.isFinite(position?.[key]) && position[key] > 0) &&
    (position.side === 'short' ? (position.initialStop ?? position.stop) > position.entry && position.target < position.entry && position.stop <= (position.initialStop ?? position.stop) && position.stop > position.target : (position.side === undefined || position.side === 'long') && (position.initialStop ?? position.stop) < position.entry && position.target > position.entry && position.stop >= (position.initialStop ?? position.stop) && position.stop < position.target) &&
    (!('funding' in position) || Number.isFinite(position.funding)) &&
    (!('lastFundingTime' in position) || (Number.isSafeInteger(position.lastFundingTime) && position.lastFundingTime > position.entryTime && position.lastFundingTime <= lastTime)) &&
    Number.isSafeInteger(position.entryTime) && position.entryTime >= 0 && position.entryTime <= lastTime;
}

function validateCheckpoint(state) {
  const { cash, peak, maxDrawdown, fees, wins, halted, lastTime, lastPrice, position, journal } = state;
  if (![cash, peak, maxDrawdown, fees].every(value => Number.isFinite(value) && value >= 0) ||
    ('limits' in state && !validLimits(state.limits)) || peak <= 0 || maxDrawdown > 1 || typeof halted !== 'boolean' || !Number.isSafeInteger(lastTime) ||
    lastTime < -1 || (lastTime === -1 ? lastPrice !== null : !(Number.isFinite(lastPrice) && lastPrice > 0)) ||
    (position !== null && !validPosition(position, lastTime)) ||
    !Array.isArray(journal) || !journal.every(trade => validPosition(trade, lastTime) &&
      Number.isSafeInteger(trade.exitTime) && trade.exitTime >= trade.entryTime && trade.exitTime <= lastTime &&
      Number.isFinite(trade.exitPrice) && trade.exitPrice > 0 && Number.isFinite(trade.pnl) &&
      typeof trade.reason === 'string') ||
    wins !== journal.filter(trade => trade.pnl > 0).length) {
    throw new RangeError('Повреждено сохранение виртуального счёта');
  }
}

export function createPaper(config = defaults, checkpoint, {approveEntry = () => true, allowShort = false, futuresMargin = false, maintenanceRate = .005, protectiveStops = false, pumpExit = null} = {}) {
  if (typeof protectiveStops !== 'boolean' && protectiveStops !== 'breakEven') throw new TypeError('Invalid protective stop policy');
  if (typeof approveEntry !== 'function') throw new TypeError('Invalid entry approval policy');
  config = { dailyLoss: defaults.dailyLoss, weeklyLoss: defaults.weeklyLoss, ...config };
  validateConfig(config);
  if (typeof futuresMargin !== 'boolean' || !Number.isFinite(maintenanceRate) || maintenanceRate < 0 || maintenanceRate >= .5) throw new RangeError('Invalid margin configuration');
  const margin = (p, price) => isolatedMargin(p, price, {fee, slippage, maintenanceRate});
  const { balance, fee, slippage, drawdown } = config;
  let cash = balance, position = null, peak = balance, maxDrawdown = 0;
  let fees = 0, wins = 0, halted = false, lastTime = -1, lastPrice = null;
  let journal = [];
  if (checkpoint !== undefined) {
    validateCheckpoint(checkpoint);
    ({ cash, position, peak, maxDrawdown, fees, wins, halted, lastTime, lastPrice, journal } =
      structuredClone(checkpoint));
  }

  const net = (price, qty) => price * qty * (1 - slippage) * (1 - fee);

  const shortValue = (price, p) => p.cost + p.qty * (p.entry * (1-fee) - price * (1+slippage)*(1+fee));
  const equityNow = () => cash + (position ? (position.side === 'short' ? shortValue(lastPrice, position) : net(lastPrice, position.qty)) + (position.funding ?? 0) : 0);
  // Older saves have no record of equity at prior UTC boundaries. Begin measuring at restore.
  const baseline = equityNow();
  let { dayStart, weekStart, dailyHalted, weeklyHalted, killSwitch } = checkpoint?.limits ??
    { dayStart: baseline, weekStart: baseline, dailyHalted: false, weeklyHalted: false, killSwitch: false };

  function canEnter(time = lastTime) {
    return !position && !halted && !killSwitch &&
      (!dailyHalted || dayOf(time) !== dayOf(lastTime)) &&
      (!weeklyHalted || weekOf(time) !== weekOf(lastTime));
  }

  function setKillSwitch(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Ожидается логическое значение');
    killSwitch = enabled;
  }

  function exit(time, price, reason) {
    const short = position.side === 'short';
    const proceeds = short ? shortValue(price, position) : net(price, position.qty);
    const pnl = (futuresMargin ? Math.max(0, proceeds + (position.funding ?? 0)) : proceeds + (position.funding ?? 0)) - position.cost;
    cash = Math.max(0, cash + (futuresMargin ? Math.max(0, proceeds + (position.funding ?? 0)) : proceeds + (position.funding ?? 0)));
    fees += position.qty * price * (short ? 1 + slippage : 1 - slippage) * fee;
    wins += Number(pnl > 0);
    journal.push({ ...position, exitTime: time, exitPrice: price * (short ? 1 + slippage : 1 - slippage), pnl, reason });
    position = null;
  }

  function mark() {
    const equity = equityNow();
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
    halted ||= maxDrawdown >= drawdown;
    dailyHalted ||= lossFrom(dayStart, equity) >= config.dailyLoss;
    weeklyHalted ||= lossFrom(weekStart, equity) >= config.weeklyLoss;
    return equity;
  }

  function step([time, open, high, low, close], signal, fundingEvent, {manualExit=false}={}) {
    if (time <= lastTime) throw new RangeError('Свеча уже обработана');
    if (fundingEvent !== undefined && (fundingEvent.time !== time || !Number.isFinite(fundingEvent.rate) || !Number.isFinite(fundingEvent.markPrice) || fundingEvent.markPrice <= 0)) throw new RangeError('Invalid opening funding event');
    // Carry prior closing equity into each new period so opening gaps count toward its loss.
    if (lastTime < 0 || dayOf(time) !== dayOf(lastTime)) {
      dayStart = equityNow();
      dailyHalted = false;
    }
    if (lastTime < 0 || weekOf(time) !== weekOf(lastTime)) {
      weekStart = equityNow();
      weeklyHalted = false;
    }
    lastTime = time;
    lastPrice = open;
    if (fundingEvent !== undefined) applyFunding(fundingEvent);
    lastPrice = close;
    let entryDecision = 'accountBlocked';
    if (signal && canEnter()) {
      const order = signal.side === 'short' ? (allowShort ? sizeShort(cash, open, signal.risk, config, signal.levels) : null) : sizeLong(cash, open, signal.risk, config, signal.levels);
      entryDecision = order ? 'approvalRejected' : 'invalidOrder';
      // Evaluate the proposed order using opening equity, not the future candle close.
      if (order && approveEntry(Object.freeze({...order, time, equity:cash})) === true) {
        position = { ...order, entryTime: time, ...(protectiveStops || pumpExit ? {initialStop:order.stop} : {}) };
        cash = Math.max(0, cash - order.cost);
        fees += order.qty * order.entry * fee;
        entryDecision = 'entered';
      }
    }
    if (position) {
      const m = futuresMargin ? margin(position, open) : null;
      if (m?.liquidatable) exit(time, open, 'Ликвидация с гэпом');
      else if (manualExit) exit(time,open,'Ручной выход');
      else if (pumpExit && position.timeoutPending) exit(time,open,'Таймер активации');
      else if (position.side === 'short') {
        if (open >= position.stop) exit(time, open, 'Стоп с гэпом');
        else if (open <= position.target) exit(time, position.target, 'Цель');
        else if (m && m.liquidationPrice > 0 && high >= m.liquidationPrice && m.liquidationPrice <= position.stop) exit(time, m.liquidationPrice, 'Ликвидация');
        else if (high >= position.stop) exit(time, position.stop, 'Стоп');
        else if (low <= position.target) exit(time, position.target, 'Цель');
      } else if (open <= position.stop) exit(time, open, 'Стоп с гэпом');
      else if (open >= position.target) exit(time, position.target, 'Цель');
      else if (m && m.liquidationPrice > 0 && low <= m.liquidationPrice && m.liquidationPrice >= position.stop) exit(time, m.liquidationPrice, 'Ликвидация');
      else if (low <= position.stop) exit(time, position.stop, pumpExit && position.stop>position.initialStop?'Трейлинг-стоп':'Стоп');
      else if (high >= position.target) exit(time, position.target, 'Цель');
    }
    if (position && pumpExit) {
      const updated=trailAfterClose({...position,peak:position.peak??position.entry},high,pumpExit);
      Object.assign(position,updated);
      position.timeoutPending=time+pumpExit.duration-position.entryTime>=pumpExit.activationTimeout &&
        position.peak<position.entry*(1+pumpExit.activation);
    }
    if (position && protectiveStops) {
      position.initialStop ??= position.stop;
      position.stop = protectiveStop(position, close, {fee, slippage, trailR: protectiveStops==='breakEven'?Number.MAX_VALUE:2});
    }
    mark();
    return entryDecision;
  }

  // Explicit settlement at the current candle boundary; callers must supply actual funding events.
  function applyFunding({time, markPrice, rate}) {
    if (!Number.isSafeInteger(time) || time !== lastTime) throw new RangeError('Funding must match current candle time');
    if (!position || time <= position.entryTime || time <= (position.lastFundingTime ?? -1)) return 0;
    const flow = fundingCashflow({side: position.side ?? 'long', qty: position.qty, markPrice, rate});
    // Reserve funding inside position value so negative flows do not disappear when free cash is zero.
    position.funding = (position.funding ?? 0) + flow;
    position.lastFundingTime = time;
    if (futuresMargin && margin(position, markPrice).liquidatable) exit(time, markPrice, 'Ликвидация после funding');
    mark();
    return flow;
  }

  function finish(reason = 'Конец периода') {
    if (position) exit(lastTime, lastPrice, reason);
    mark();
  }

  function snapshot() {
    const equity = equityNow();
    return { cash, equity, ...(futuresMargin ? {freeMargin:cash, usedMargin:position?.cost ?? 0, margin:position ? margin(position,lastPrice) : null} : {}), dailyLoss: lossFrom(dayStart, equity), weeklyLoss: lossFrom(weekStart, equity),
      dailyHalted, weeklyHalted, killSwitch,
      position: position && { ...position }, maxDrawdown, halted, fees, wins, trades: journal.length };
  }

  function save() {
    return structuredClone({ cash, position, peak, maxDrawdown, fees, wins, halted, lastTime, lastPrice, journal,
      limits: { dayStart, weekStart, dailyHalted, weeklyHalted, killSwitch } });
  }

  return { step, finish, snapshot, save, canEnter, setKillSwitch, applyFunding,
    journal: () => journal.map(trade => ({ ...trade })) };
}
