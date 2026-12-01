import {compareMarkets} from './relative-strength.mjs';

// All series must represent the same market category and candle interval.
// Missing or invalid histories stay unavailable, never zero-filled.
export function marketMatrix(series,{category='spot',benchmark='BTCUSDT',duration,cutoff,periods=20}={}){
  if(!['spot','linear'].includes(category)||!Number.isSafeInteger(duration)||duration<=0||!Number.isSafeInteger(cutoff)||cutoff<duration||!Number.isSafeInteger(periods)||periods<2||periods>1000)throw new RangeError('Invalid matrix configuration');
  if(!series||typeof series!=='object'||Array.isArray(series))throw new TypeError('Expected symbol histories');
  const symbols=Object.keys(series).sort();
  if(!symbols.length||symbols.length>30||!symbols.every(s=>/^[A-Z0-9]{2,30}$/.test(s))||!symbols.includes(benchmark))throw new RangeError('Invalid market universe');
  const options={duration,cutoff,periods};
  const valid=new Map(),unavailable=[];
  for(const symbol of symbols){
    try{
      const item=series[symbol];
      if(item?.category!==category||item.symbol!==symbol)throw new RangeError('Market identity mismatch');
      compareMarkets(item.rows,item.rows,options);
      valid.set(symbol,item.rows);
    }catch{unavailable.push(symbol);}
  }
  const matrix=symbols.map(()=>symbols.map(()=>null));
  for(let i=0;i<symbols.length;i++){
    for(let j=i;j<symbols.length;j++){
      const a=valid.get(symbols[i]),b=valid.get(symbols[j]);
      if(!a||!b)continue;
      try{matrix[i][j]=matrix[j][i]=compareMarkets(a,b,options).correlation;}catch{}
    }
  }
  const ranking=[];
  if(valid.has(benchmark)){
    for(const symbol of symbols){
      if(symbol===benchmark||!valid.has(symbol))continue;
      try{ranking.push({symbol,...compareMarkets(valid.get(symbol),valid.get(benchmark),options)});}catch{}
    }
    ranking.sort((a,b)=>b.relativeStrength-a.relativeStrength||a.symbol.localeCompare(b.symbol));
  }
  return {category,benchmark,periods,duration,asOf:Math.floor(cutoff/duration)*duration,symbols,matrix,ranking,unavailable,benchmarkAvailable:valid.has(benchmark)};
}
