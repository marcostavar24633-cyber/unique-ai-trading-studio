// Public allLiquidation stream: S identifies the liquidated position side.
// p is bankruptcy price, so quantity * p is estimated notional, not realized loss.
export function createLiquidationWindow(symbol,{windowMs=60000,maxEntries=20000,now=Date.now}={}){
  if(typeof symbol!=='string'||! /^[A-Z0-9]{2,26}USDT$/.test(symbol)||!Number.isSafeInteger(windowMs)||windowMs<=0||!Number.isSafeInteger(maxEntries)||maxEntries<1||typeof now!=='function')throw new RangeError('Invalid USDT liquidation window');
  let rows=[],startedAt=null,lossUntil=null;
  function reset(){rows=[];startedAt=null;lossUntil=null;}
  function start(){reset();startedAt=now();}
  function prune(at){rows=rows.filter(row=>row.time>at-windowMs);}
  function ingest(data){
    if(startedAt===null)throw new Error('Liquidation observation not started');
    if(!Array.isArray(data)||!data.length)throw new RangeError('Invalid liquidation batch');
    const at=now();
    const batch=data.map(t=>{
      if(!t||t.s!==symbol||!['Buy','Sell'].includes(t.S)||!Number.isSafeInteger(t.T)||t.T<=0||t.T>at+5000||typeof t.v!=='string'||typeof t.p!=='string')throw new RangeError('Invalid liquidation event');
      if(!/^\d+(\.\d+)?$/.test(t.v)||!/^\d+(\.\d+)?$/.test(t.p))throw new RangeError('Invalid liquidation decimal');
      const size=Number(t.v),price=Number(t.p),notional=size*price;
      if(!Number.isFinite(size)||size<=0||!Number.isFinite(price)||price<=0||!Number.isFinite(notional)||notional<=0)throw new RangeError('Invalid liquidation values');
      return {time:t.T,side:t.S,size,notional};
    });
    prune(at);
    // The protocol has no event ID. Do not discard identical legitimate events.
    for(const row of batch)if(row.time>at-windowMs&&row.time>=startedAt)rows.push(row);
    if(rows.length>maxEntries){
      rows.sort((a,b)=>a.time-b.time);
      const removed=rows.splice(0,rows.length-maxEntries);
      lossUntil=Math.max(lossUntil??0,removed.at(-1).time+windowMs);
    }
  }
  function summary(){
    const at=now();
    if(startedAt===null||at-startedAt<windowMs||lossUntil!==null&&at<lossUntil)return null;
    prune(at);
    const result={symbol,category:'linear',windowMs,longCount:0,shortCount:0,longNotional:0,shortNotional:0};
    for(const row of rows){
      if(row.time>at)continue;
      if(row.side==='Buy'){result.longCount++;result.longNotional+=row.notional;}
      else{result.shortCount++;result.shortNotional+=row.notional;}
    }
    return Number.isFinite(result.longNotional+result.shortNotional)?result:null;
  }
  return {start,reset,ingest,summary};
}
