import {validateHistory} from './candles.mjs';

// OHLCV-only proxies: these are not exchange order-book or aggressor-side data.
export function analyzeMarketStructure(rows,{lookback=100,pivotStrength=2,equalLevelTolerance=0.001,volumeWindow=20,volumeMultiple=1.5}={}){
  if(!Array.isArray(rows)||!Number.isSafeInteger(lookback)||lookback<20||lookback>500||
    !Number.isSafeInteger(pivotStrength)||pivotStrength<1||pivotStrength>5||
    !Number.isFinite(equalLevelTolerance)||equalLevelTolerance<0||equalLevelTolerance>0.02||
    !Number.isSafeInteger(volumeWindow)||volumeWindow<5||volumeWindow>100||
    !Number.isFinite(volumeMultiple)||volumeMultiple<1||volumeMultiple>10)
    throw new RangeError('Invalid market structure configuration');
  try{validateHistory(rows);}catch{return {available:false,signals:[],reasons:['INVALID_CANDLE_HISTORY']};}
  const data=rows.slice(-Math.max(lookback,volumeWindow+1));
  if(data.length<Math.max(lookback,pivotStrength*2+5,volumeWindow+1))return {available:false,signals:[],reasons:['INSUFFICIENT_HISTORY']};
  const pivots=[];
  for(let i=pivotStrength;i<data.length-pivotStrength;i++){
    const high=data[i][2],low=data[i][3];
    if(Array.from({length:pivotStrength},(_,k)=>k+1).every(k=>high>data[i-k][2]&&high>=data[i+k][2]))
      pivots.push({type:'high',index:i,price:high,time:data[i][0]});
    if(Array.from({length:pivotStrength},(_,k)=>k+1).every(k=>low<data[i-k][3]&&low<=data[i+k][3]))
      pivots.push({type:'low',index:i,price:low,time:data[i][0]});
  }
  const signals=[];
  const last=data.at(-1),previous=data.at(-2);
  const highs=pivots.filter(p=>p.type==='high'),lows=pivots.filter(p=>p.type==='low');
  const pair=(list)=>{
    const out=[];
    for(let i=1;i<list.length;i++){
      const a=list[i-1],b=list[i];
      if(Math.abs(a.price-b.price)/Math.max(a.price,b.price)<=equalLevelTolerance)
        out.push({level:(a.price+b.price)/2,firstTime:a.time,secondTime:b.time});
    }
    return out;
  };
  const equalHighs=pair(highs),equalLows=pair(lows);
  for(const level of equalHighs)signals.push({type:'EQUAL_HIGHS',direction:'liquidity_above',...level});
  for(const level of equalLows)signals.push({type:'EQUAL_LOWS',direction:'liquidity_below',...level});
  const lastHigh=highs.at(-1),lastLow=lows.at(-1);
  let structureDirection=0;
  const priorHigh=highs.filter(p=>p.index<data.length-2).at(-1);
  const priorLow=lows.filter(p=>p.index<data.length-2).at(-1);
  if(priorHigh&&previous[4]<=priorHigh.price&&last[4]>priorHigh.price)structureDirection=1;
  if(priorLow&&previous[4]>=priorLow.price&&last[4]<priorLow.price)structureDirection=-1;
  if(structureDirection){
    const previousBreak=signals.filter(s=>s.type==='BOS'||s.type==='CHOCH').at(-1);
    const change=previousBreak&&((previousBreak.direction==='bullish'&&structureDirection<0)||(previousBreak.direction==='bearish'&&structureDirection>0));
    signals.push({type:change?'CHOCH':'BOS',direction:structureDirection>0?'bullish':'bearish',
      level:structureDirection>0?priorHigh.price:priorLow.price,time:last[0]});
  }
  for(const level of equalHighs){
    if(previous[2]<=level.level&&last[2]>level.level&&last[4]<level.level)
      signals.push({type:'LIQUIDITY_SWEEP',direction:'bearish',level:level.level,time:last[0]});
  }
  for(const level of equalLows){
    if(previous[3]>=level.level&&last[3]<level.level&&last[4]>level.level)
      signals.push({type:'LIQUIDITY_SWEEP',direction:'bullish',level:level.level,time:last[0]});
  }
  const a=data.at(-3),c=last;
  if(c[3]>a[2])signals.push({type:'FVG',direction:'bullish',low:a[2],high:c[3],time:c[0]});
  if(c[2]<a[3])signals.push({type:'FVG',direction:'bearish',low:c[2],high:a[3],time:c[0]});
  const priorOpposing=data.slice(-Math.min(20,data.length-1),-1).reverse();
  if(structureDirection){
    const candle=priorOpposing.find(r=>structureDirection*(r[4]-r[1])<0);
    if(candle)signals.push({type:'ORDER_BLOCK_CANDIDATE',direction:structureDirection>0?'bullish':'bearish',
      low:candle[3],high:candle[2],time:candle[0]});
  }
  const baseline=data.slice(-(volumeWindow+1),-1).reduce((sum,r)=>sum+r[5],0)/volumeWindow;
  const relativeVolume=baseline>0?last[5]/baseline:null;
  const body=last[4]-last[1],range=last[2]-last[3];
  if(relativeVolume!==null&&relativeVolume>=volumeMultiple&&range>0)
    signals.push({type:'VOLUME_IMPULSE_PROXY',direction:body>0?'bullish':body<0?'bearish':'neutral',
      relativeVolume,bodyFraction:Math.abs(body)/range,time:last[0]});
  return {available:true,asOf:last[0],signals,pivots:{highs,lows},metrics:{relativeVolume,
    lastSwingHigh:lastHigh?.price??null,lastSwingLow:lastLow?.price??null},
    limitations:['OHLCV data cannot identify bid/ask aggressor flow or order-book liquidity','Order blocks and fair-value gaps are heuristic price-action annotations']};
}
