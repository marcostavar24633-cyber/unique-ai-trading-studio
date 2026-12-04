// Feed closed OHLCV bars in chronological order. All timestamps identify bars by open time.
export function structureEvents(rows) {
  const levels = [];
  const gaps = [];
  const events = [];
  const lastPivot = { high: new Map(), low: new Map() };

  function recordPivot(side, price, pivotTime, confirmedAt) {
    const previous = lastPivot[side].get(price);
    if (previous !== undefined) {
      levels.push({ side, price, firstTime: previous, secondTime: pivotTime, confirmedAt });
    }
    lastPivot[side].set(price, pivotTime);
  }

  function recordGap(direction, lower, upper, time) {
    gaps.push({ direction, lower, upper, formedAt: time, status: 'open', touchedAt: null, filledAt: null });
    events.push({ type: 'gap-open', direction, formedAt: time, time });
  }

  for (let i = 0; i < rows.length; i++) {
    const [time, , high, low, close] = rows[i];
    for (const level of levels) {
      if (level.resolution) continue;
      const upper = level.side === 'high';
      if (upper ? high <= level.price : low >= level.price) continue;
      const returnedInside = upper ? close < level.price : close > level.price;
      level.resolution = { type: returnedInside ? 'sweep' : 'break', time };
    }
    for (const gap of gaps) {
      if (gap.status === 'filled' || low > gap.upper || high < gap.lower) continue;
      const { direction, formedAt } = gap;
      if (gap.status === 'open') {
        gap.status = 'partial';
        gap.touchedAt = time;
        events.push({ type: 'gap-touch', direction, formedAt, time });
      }
      // A traded range must include the far boundary. Jumping over the whole zone is not a fill.
      const farEdge = direction === 'bullish' ? gap.lower : gap.upper;
      if (low <= farEdge && high >= farEdge) {
        gap.status = 'filled';
        gap.filledAt = time;
        events.push({ type: 'gap-fill', direction, formedAt, time });
      }
    }

    if (i >= 2) {
      const earlier = rows[i - 2];
      if (low > earlier[2]) recordGap('bullish', earlier[2], low, time);
      if (high < earlier[3]) recordGap('bearish', high, earlier[3], time);
    }
    if (i >= 4) {
      const pivot = rows[i - 2];
      const neighbors = [rows[i - 4], rows[i - 3], rows[i - 1], rows[i]];
      if (neighbors.every(row => row[2] < pivot[2])) recordPivot('high', pivot[2], pivot[0], time);
      if (neighbors.every(row => row[3] > pivot[3])) recordPivot('low', pivot[3], pivot[0], time);
    }
  }
  return { levels, gaps, events };
}
