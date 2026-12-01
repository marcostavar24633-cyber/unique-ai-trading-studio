export function validateConfig({ balance, fee, slippage, risk, exposure, drawdown, dailyLoss = .01, weeklyLoss = .03 }) {
  if (!(Number.isFinite(balance) && balance > 0 &&
    fee >= 0 && fee <= .05 && slippage >= 0 && slippage <= .05 &&
    risk > 0 && risk <= .05 && exposure > 0 && exposure <= 1 &&
    Number.isFinite(dailyLoss) && dailyLoss > 0 && dailyLoss <= 1 &&
    Number.isFinite(weeklyLoss) && weeklyLoss > 0 && weeklyLoss <= 1 && drawdown > 0 && drawdown <= 1)) {
    throw new RangeError('Проверьте баланс, расходы и лимиты риска');
  }
}

export function sizeLong(cash, open, distance, config) {
  const entry = open * (1 + config.slippage);
  const stop = entry - distance;
  if (!(stop > 0 && stop < entry)) return null;
  const unitCost = entry * (1 + config.fee);
  const stopProceeds = stop * (1 - config.slippage) * (1 - config.fee);
  const qty = Math.min(cash * config.exposure / unitCost,
    cash * config.risk / (unitCost - stopProceeds));
  if (!(qty > 0)) return null;
  return { entry, stop, target: entry + 2 * distance, qty, cost: qty * unitCost };
}
