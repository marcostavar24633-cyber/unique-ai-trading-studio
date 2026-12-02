export function validateConfig({ balance, fee, slippage, risk, exposure, drawdown, dailyLoss = .01, weeklyLoss = .03 }) {
  if (![fee, slippage, risk, exposure, drawdown].every(Number.isFinite) || !(Number.isFinite(balance) && balance > 0 &&
    fee >= 0 && fee <= .05 && slippage >= 0 && slippage <= .05 &&
    risk > 0 && risk <= .05 && exposure > 0 && exposure <= 1 &&
    Number.isFinite(dailyLoss) && dailyLoss > 0 && dailyLoss <= 1 &&
    Number.isFinite(weeklyLoss) && weeklyLoss > 0 && weeklyLoss <= 1 && drawdown > 0 && drawdown <= 1)) {
    throw new RangeError('Проверьте баланс, расходы и лимиты риска');
  }
}

export function longEntryPrices(open, distance, slippage, levels) {
  const entry = open * (1 + slippage);
  return { entry, stop: levels?.stop ?? entry - distance };
}

export function sizeLong(cash, open, distance, config, levels) {
  if (![cash, open, distance, config.slippage, config.fee, config.exposure, config.risk].every(Number.isFinite) || cash <= 0 || open <= 0 || distance <= 0 || config.slippage < 0 || config.slippage > .05 || config.fee < 0 || config.fee > .05 || config.exposure <= 0 || config.exposure > 1 || config.risk <= 0 || config.risk > .05) return null;
  const { entry, stop } = longEntryPrices(open, distance, config.slippage, levels);
  // The candle's opening price is the first market price used for stop checks.
  if (!(stop > 0 && stop < open)) return null;
  const unitCost = entry * (1 + config.fee);
  const stopProceeds = stop * (1 - config.slippage) * (1 - config.fee);
  const qty = Math.min(cash * config.exposure / unitCost,
    cash * config.risk / (unitCost - stopProceeds));
  const target = levels?.target ?? entry + 2 * distance, cost = qty * unitCost;
  if (!(qty > 0 && cost > 0 && target > entry) || ![entry, stop, target, qty, cost, unitCost, stopProceeds].every(Number.isFinite)) return null;
  return { entry, stop, target, qty, cost };
}

 // Isolated, unleveraged synthetic short sizing. No exchange orders.
export function sizeShort(cash, open, distance, config, levels) {
  const {fee,slippage,exposure,risk}=config;
  if (![cash,open,distance,fee,slippage,exposure,risk].every(Number.isFinite) || cash<=0 || open<=0 || distance<=0 || fee<0 || fee>.05 || slippage<0 || slippage>.05 || exposure<=0 || exposure>1 || risk<=0 || risk>.05) return null;
  const entry=open*(1-slippage),stop=levels?.stop??entry+distance,target=levels?.target??entry-2*distance;
  const unitCost=entry*(1+fee);
  const loss=stop*(1+slippage)*(1+fee)-entry*(1-fee);
  const qty=Math.min(cash*exposure/unitCost,cash*risk/loss),cost=qty*unitCost;
  if (![entry,stop,target,loss,qty,cost].every(Number.isFinite)||!(target>0&&target<entry&&stop>open&&loss>0&&qty>0&&cost>0)) return null;
  return {side:'short',entry,stop,target,qty,cost};
}
