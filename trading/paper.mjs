import { sizeLong, validateConfig } from './risk.mjs';

export const defaults = Object.freeze({
  balance: 10000, fee: .001, slippage: .0005, risk: .01, exposure: 1, drawdown: .2,
});

export function validateHistory(rows) {
  let previous = -1;
  for (const row of rows) {
    const [time, open, high, low, close, volume] = row;
    if (row.length !== 6 || !row.every(Number.isFinite) || !Number.isSafeInteger(time) ||
      time <= previous || low <= 0 || volume < 0 ||
      low > Math.min(open, close) || high < Math.max(open, close)) {
      throw new RangeError('Некорректные или неупорядоченные свечи');
    }
    previous = time;
  }
}

function validPosition(position, lastTime) {
  return ['entry', 'stop', 'target', 'qty', 'cost'].every(key =>
    Number.isFinite(position?.[key]) && position[key] > 0) &&
    position.stop < position.entry && position.target > position.entry &&
    Number.isSafeInteger(position.entryTime) && position.entryTime >= 0 && position.entryTime <= lastTime;
}

function validateCheckpoint(state) {
  const { cash, peak, maxDrawdown, fees, wins, halted, lastTime, lastPrice, position, journal } = state;
  if (![cash, peak, maxDrawdown, fees].every(value => Number.isFinite(value) && value >= 0) ||
    peak <= 0 || maxDrawdown > 1 || typeof halted !== 'boolean' || !Number.isSafeInteger(lastTime) ||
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

export function createPaper(config = defaults, checkpoint) {
  config = { ...config };
  validateConfig(config);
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

  function exit(time, price, reason) {
    const proceeds = net(price, position.qty);
    const pnl = proceeds - position.cost;
    cash += proceeds;
    fees += position.qty * price * (1 - slippage) * fee;
    wins += Number(pnl > 0);
    journal.push({ ...position, exitTime: time, exitPrice: price * (1 - slippage), pnl, reason });
    position = null;
  }

  function mark() {
    const equity = cash + (position ? net(lastPrice, position.qty) : 0);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
    halted ||= maxDrawdown >= drawdown;
    return equity;
  }

  function step([time, open, high, low, close], signal) {
    if (time <= lastTime) throw new RangeError('Свеча уже обработана');
    lastTime = time;
    lastPrice = close;
    if (!position && signal && !halted) {
      const order = sizeLong(cash, open, signal.risk, config);
      if (order) {
        position = { ...order, entryTime: time };
        cash = Math.max(0, cash - order.cost);
        fees += order.qty * order.entry * fee;
      }
    }
    if (position) {
      if (open <= position.stop) exit(time, open, 'Стоп с гэпом');
      else if (open >= position.target) exit(time, position.target, 'Цель');
      else if (low <= position.stop) exit(time, position.stop, 'Стоп');
      else if (high >= position.target) exit(time, position.target, 'Цель');
    }
    mark();
  }

  function finish() {
    if (position) exit(lastTime, lastPrice, 'Конец периода');
    mark();
  }

  function snapshot() {
    return { cash, equity: cash + (position ? net(lastPrice, position.qty) : 0),
      position: position && { ...position }, maxDrawdown, halted, fees, wins, trades: journal.length };
  }

  function save() {
    return structuredClone({ cash, position, peak, maxDrawdown, fees, wins, halted, lastTime, lastPrice, journal });
  }

  return { step, finish, snapshot, save, canEnter: () => !position && !halted,
    journal: () => journal.map(trade => ({ ...trade })) };
}
