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
export function structure(rows){let hi=null,lo=null,trend=0,last="Нет подтверждённого пробоя",gap=null,block=null,sweep=null;for(let i=4;i<rows.length;i++){const j=i-2,a=rows[j],r=rows[i],prev=rows[i-1];if([-2,-1,1,2].every(k=>a[2]>rows[j+k][2]))hi={v:a[2],used:false};if([-2,-1,1,2].every(k=>a[3]<rows[j+k][3]))lo={v:a[3],used:false};if(hi&&!hi.used&&r[2]>hi.v&&r[4]<hi.v)sweep="Верхний уровень: "+hi.v;if(lo&&!lo.used&&r[3]<lo.v&&r[4]>lo.v)sweep="Нижний уровень: "+lo.v;let d=0;if(hi&&!hi.used&&r[4]>hi.v&&prev[4]<=hi.v){d=1;hi.used=true}if(lo&&!lo.used&&r[4]<lo.v&&prev[4]>=lo.v){d=-1;lo.used=true}if(d){last=(trend&&trend!==d?"CHoCH":"BOS")+(d>0?" вверх":" вниз");trend=d;block=null;for(let k=i-1;k>=Math.max(0,i-10);k--){const b=rows[k];if(d*(b[4]-b[1])<0){block=[b[3],b[2]];break}}}if(r[3]>rows[i-2][2])gap=["Бычий",rows[i-2][2],r[3]];else if(r[2]<rows[i-2][3])gap=["Медвежий",r[2],rows[i-2][3]]}return [last,"Последние экстремумы: "+(lo?.v??"—")+" / "+(hi?.v??"—"),"Последний захват уровня: "+(sweep??"—"),"Последний FVG: "+(gap?.join(" / ")??"—"),"Кандидат Order Block: "+(block?.join(" — ")??"—")].join("\n")}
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
