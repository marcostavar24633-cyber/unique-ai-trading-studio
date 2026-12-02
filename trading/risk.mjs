export function validateConfig({ balance, fee, slippage, risk, exposure, drawdown, dailyLoss = .01, weeklyLoss = .03 }) {
  if (![fee, slippage, risk, exposure, drawdown].every(Number.isFinite) || !(Number.isFinite(balance) && balance > 0 &&
    fee >= 0 && fee <= .05 && slippage >= 0 && slippage <= .05 &&
    risk > 0 && risk <= .05 && exposure > 0 && exposure <= 1 &&
    Number.isFinite(dailyLoss) && dailyLoss > 0 && dailyLoss <= 1 &&
    Number.isFinite(weeklyLoss) && weeklyLoss > 0 && weeklyLoss <= 1 && drawdown > 0 && drawdown <= 1)) {
    throw new RangeError('Проверьте баланс, расходы и лимиты риска');
  }
}

export function sizeLong(cash, open, distance, config) {
  if (![cash, open, distance, config.slippage, config.fee, config.exposure, config.risk].every(Number.isFinite) || cash <= 0 || open <= 0 || distance <= 0 || config.slippage < 0 || config.slippage > .05 || config.fee < 0 || config.fee > .05 || config.exposure <= 0 || config.exposure > 1 || config.risk <= 0 || config.risk > .05) return null;
  const entry = open * (1 + config.slippage);
  const stop = entry - distance;
  if (!(stop > 0 && stop < entry)) return null;
  const unitCost = entry * (1 + config.fee);
  const stopProceeds = stop * (1 - config.slippage) * (1 - config.fee);
  const qty = Math.min(cash * config.exposure / unitCost,
    cash * config.risk / (unitCost - stopProceeds));
  const target = entry + 2 * distance, cost = qty * unitCost;
  if (!(qty > 0 && cost > 0 && target > entry) || ![entry, stop, target, qty, cost, unitCost, stopProceeds].every(Number.isFinite)) return null;
  return { entry, stop, target, qty, cost };
}
