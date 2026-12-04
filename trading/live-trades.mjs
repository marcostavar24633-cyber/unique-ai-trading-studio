// Bybit V5 publicTrade data, scoped to one symbol and connection.
export function createLiveTrades(symbol,{windowMs=60000,maxAgeMs=120000,maxEntries=20000,now=Date.now}={}){
  if(!/^[A-Z0-9]{2,30}$/.test(symbol)||!Number.isSafeInteger(maxEntries)||maxEntries<1||!Number.isFinite(windowMs)||windowMs<=0||!Number.isFinite(maxAgeMs)||maxAgeMs<windowMs||typeof now!=='function')throw new RangeError('Invalid trade tape configuration');
  let rows=new Map(), incompleteUntil=0;
  function prune(at){
    for(const [id,row] of rows)if(row.time<at-maxAgeMs)rows.delete(id);
  }
  function ingest(data){
    if(!Array.isArray(data)||!data.length)throw new RangeError('Invalid trade batch');
    const at=now(), batch=new Map();
    for(const t of data){
      if(!t||t.s!==symbol||typeof t.i!=='string'||!t.i||!['Buy','Sell'].includes(t.S)||!Number.isSafeInteger(t.T)||t.T<=0||t.T>at+5000||typeof t.v!=='string'||typeof t.p!=='string')throw new RangeError('Invalid public trade');
      if(!/^\d+(\.\d+)?$/.test(t.v)||!/^\d+(\.\d+)?$/.test(t.p))throw new RangeError('Invalid trade decimal');
      const size=Number(t.v),price=Number(t.p);
      if(!Number.isFinite(size)||size<=0||!Number.isFinite(price)||price<=0)throw new RangeError('Invalid trade values');
      if(t.T<at-maxAgeMs)continue;
      const [whole,fraction='']=t.p.split('.');
      const digits=fraction.replace(/0+$/,'');
      const level=whole.replace(/^0+(?=\d)/,'')+(digits?'.'+digits:'');
      const row={time:t.T,side:t.S,size,level},prev=batch.get(t.i)||rows.get(t.i);
      if(prev&&(prev.time!==row.time||prev.side!==row.side||prev.size!==size||prev.level!==level))throw new RangeError('Conflicting trade ID');
      batch.set(t.i,row);
    }
    prune(at);
    for(const [id,row] of batch)rows.set(id,row);
    if(rows.size>maxEntries){
      const ordered=[...rows].sort((a,b)=>a[1].time-b[1].time);
      for(const [id,row] of ordered.slice(0,rows.size-maxEntries)){
        incompleteUntil=Math.max(incompleteUntil,row.time+maxAgeMs);
        rows.delete(id);
      }
    }
  }
  function summary({includeFootprint=false}={}){
    const at=now();prune(at);
    if(at<=incompleteUntil)return null;
    let buy=0,sell=0,count=0,last=0;
    const levels=includeFootprint?new Map():null;
    for(const row of rows.values()){
      if(row.time<at-windowMs||row.time>at)continue;
      if(row.side==='Buy')buy+=row.size;else sell+=row.size;
      if(levels){
        const level=levels.get(row.level)??{price:row.level,buy:0,sell:0};
        if(row.side==='Buy')level.buy+=row.size;else level.sell+=row.size;
        levels.set(row.level,level);
      }
      count++;last=Math.max(last,row.time);
    }
    if(!count||!Number.isFinite(buy+sell))return null;
    const result={buy,sell,delta:buy-sell,count,last,windowMs};
    if(levels)result.footprint=[...levels.values()]
      .sort((a,b)=>(b.buy+b.sell)-(a.buy+a.sell)).slice(0,5)
      .map(level=>({...level,delta:level.buy-level.sell}));
    return result;
  }
  return {ingest,summary,reset(){rows.clear();incompleteUntil=0;}};
}
