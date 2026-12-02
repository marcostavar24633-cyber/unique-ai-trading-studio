export function rsiSeries(prices, period = 14) {
  const values = Array(prices.length).fill(null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < prices.length; i++) {
    const change = prices[i] - prices[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) values[i] = loss ? 100 - 100 / (1 + gain / loss) : gain ? 100 : 50;
  }
  return values;
}

export function rsi(prices) {
  return rsiSeries(prices).at(-1) ?? null;
}

export function ema(a,n){if(a.length<n)return [];let v=a.slice(0,n).reduce((s,x)=>s+x,0)/n;const out=[v];for(const x of a.slice(n)){v+=(x-v)*2/(n+1);out.push(v)}return out}
export function macd(closes) {
  const slow = ema(closes, 26);
  if (!slow.length) return null;
  const fast = ema(closes, 12);
  const values = slow.map((value, index) => fast[index + 14] - value);
  const line = values.at(-1);
  const signal = ema(values, 9).at(-1) ?? null;
  return { line, signal, histogram: Number.isFinite(signal) ? line - signal : null };
}

export function technical(rows) {
  const closes = rows.map(row => row[4]);
  const e20 = ema(closes, 20).at(-1);
  const e50 = ema(closes, 50).at(-1);
  const momentum = macd(closes);
  const ranges = rows.slice(1).map((row, i) => Math.max(row[2] - row[3], Math.abs(row[2] - rows[i][4]), Math.abs(row[3] - rows[i][4])));
  let atr;
  if (ranges.length >= 14) {
    atr = ranges.slice(0, 14).reduce((sum, range) => sum + range, 0) / 14;
    for (const range of ranges.slice(14)) atr = (atr * 13 + range) / 14;
  }
  const trend = e20 == null || e50 == null ? '—' : e20 > e50 ? 'Восходящий' : e20 < e50 ? 'Нисходящий' : 'Нейтральный';
  return { e20, e50, m: momentum?.line, signal: momentum?.signal ?? undefined, atr, trend };
}
export function strength(rows){let tr=0,p=0,m=0,dx=[],flows=[],forces=[];for(let i=1;i<rows.length;i++){const a=rows[i],b=rows[i-1],up=a[2]-b[2],dn=b[3]-a[3],t=Math.max(a[2]-a[3],Math.abs(a[2]-b[4]),Math.abs(a[3]-b[4])),u=up>dn&&up>0?up:0,d=dn>up&&dn>0?dn:0;if(i<=14){tr+=t;p+=u;m+=d}else{tr=tr-tr/14+t;p=p-p/14+u;m=m-m/14+d}if(i>=14)dx.push(p+m?100*Math.abs(p-m)/(p+m):0);const tp=(a[2]+a[3]+a[4])/3,prev=(b[2]+b[3]+b[4])/3;flows.push([tp>prev?tp*a[5]:0,tp<prev?tp*a[5]:0]);forces.push((a[4]-b[4])*a[5])}let adx;if(dx.length>=14){adx=dx.slice(0,14).reduce((s,v)=>s+v,0)/14;for(const v of dx.slice(14))adx=(adx*13+v)/14}const f=flows.slice(-14),pos=f.reduce((s,v)=>s+v[0],0),neg=f.reduce((s,v)=>s+v[1],0);return {adx,force:ema(forces,13).at(-1),mfi:f.length<14?undefined:neg?100-100/(1+pos/neg):pos?100:50}}
export function marketRegime(rows){if(rows.length<50)return "—";const t=technical(rows),s=strength(rows),price=rows.at(-1)[4];if(!(price>0&&Number.isFinite(s.adx)&&Number.isFinite(t.atr)))return "—";const baseline=technical(rows.slice(0,-14)).atr;const volatile=baseline>0&&t.atr/baseline>=1.5;const direction=s.adx<20?"Боковик":s.adx<25?"Переходный режим":t.e20>t.e50?"Восходящий тренд":t.e20<t.e50?"Нисходящий тренд":"Нейтральный";return direction+(volatile?" · повышенная волатильность":"")}
export function structure(rows, formatTime = time => String(time)) {
  let highPivot, lowPivot, block, gap, sweep;
  let trend = 0;
  let lastBreak;
  for (let i = 4; i < rows.length; i++) {
    const [time, , high, low, close] = rows[i];
    const previousClose = rows[i - 1][4];
    const pivot = rows[i - 2];
    const neighbors = [rows[i - 4], rows[i - 3], rows[i - 1], rows[i]];
    if (neighbors.every(row => pivot[2] > row[2])) highPivot = { price: pivot[2], used: false };
    if (neighbors.every(row => pivot[3] < row[3])) lowPivot = { price: pivot[3], used: false };
    if (highPivot && !highPivot.used && high > highPivot.price && close < highPivot.price) sweep = 'Верхний уровень: ' + highPivot.price;
    if (lowPivot && !lowPivot.used && low < lowPivot.price && close > lowPivot.price) sweep = 'Нижний уровень: ' + lowPivot.price;

    let direction = 0;
    if (highPivot && !highPivot.used && close > highPivot.price && previousClose <= highPivot.price) {
      direction = 1;
      highPivot.used = true;
    }
    if (lowPivot && !lowPivot.used && close < lowPivot.price && previousClose >= lowPivot.price) {
      direction = -1;
      lowPivot.used = true;
    }

    if (direction) {
      lastBreak = {
        label: (trend && trend !== direction ? 'CHoCH' : 'BOS') + (direction > 0 ? ' вверх' : ' вниз'),
        price: direction > 0 ? highPivot.price : lowPivot.price,
        time,
      };
      trend = direction;
      block = undefined;
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
        const [sourceTime, open, upper, lower, sourceClose] = rows[j];
        if (direction * (sourceClose - open) < 0) {
          block = { sourceTime, upper, lower, confirmedAt: time };
          break;
        }
      }
    } else if (block && block.invalidatedAt === undefined) {
      const invalid = trend > 0 ? close < block.lower : close > block.upper;
      if (invalid) block.invalidatedAt = time;
      else if (block.touchedAt === undefined && low <= block.upper && high >= block.lower) block.touchedAt = time;
    }

    if (low > pivot[2]) gap = ['Бычий', pivot[2], low];
    else if (high < pivot[3]) gap = ['Медвежий', high, pivot[3]];
  }
  const state = block?.invalidatedAt !== undefined ? 'аннулирован ' + formatTime(block.invalidatedAt)
    : block?.touchedAt !== undefined ? 'первое касание ' + formatTime(block.touchedAt) : 'без касания';
  const blockLabel = block
    ? `${block.lower} — ${block.upper} · свеча ${formatTime(block.sourceTime)} · подтверждение ${formatTime(block.confirmedAt)} · ${state}`
    : '—';
  return [
    lastBreak?.label ?? 'Нет подтверждённого пробоя',
    ...(lastBreak ? [`Пробитый уровень: ${lastBreak.price} · закрытие ${formatTime(lastBreak.time)}`] : []),
    'Последние экстремумы: ' + (lowPivot?.price ?? '—') + ' / ' + (highPivot?.price ?? '—'),
    'Последний захват уровня: ' + (sweep ?? '—'),
    'Последний FVG: ' + (gap?.join(' / ') ?? '—'),
    'Кандидат Order Block: ' + blockLabel,
  ].join('\n');
}
export function volumeSummary(rows) {
  if (rows.length < 20) return 'Недостаточно данных';
  const recent = rows.slice(-20);
  const total = recent.reduce((sum, row) => sum + row[5], 0);
  const weighted = recent.reduce((sum, row) => sum + ((row[2] + row[3] + row[4]) / 3) * row[5], 0);
  const average = rows.length > 20 ? rows.slice(-21, -1).reduce((sum, row) => sum + row[5], 0) / 20 : 0;
  const vwap = total ? (weighted / total).toPrecision(7) : '—';
  const relativeVolume = average ? (rows.at(-1)[5] / average).toFixed(2) + 'x' : '—';
  return `Скользящий VWAP 20: ${vwap} · относительный объём: ${relativeVolume}`;
}
export function divergences(rows){const values=rsiSeries(rows.map(row => row[4])),signals=[];for(const [col,sign] of [[3,1],[2,-1]]){let prev=-1;for(let i=16;i<rows.length-2;i++){if(![-2,-1,1,2].every(k=>sign*(rows[i+k][col]-rows[i][col])>0))continue;if(prev>=0&&i-prev<=60&&sign*(rows[i][col]-rows[prev][col])<0&&sign*(values[i]-values[prev])>=3)signals.push({i,confirmed:i+2,sign});prev=i}}return {values,signals:signals.sort((a,b)=>a.confirmed-b.confirmed)}}
