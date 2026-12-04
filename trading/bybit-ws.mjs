import {createOrderbook} from './bybit-book.mjs';
// Public market streams only; no authentication or order operations.
function validKline(c,interval){
  if(!c||c.interval!==interval||typeof c.confirm!=='boolean'||!Number.isSafeInteger(c.start)||!Number.isSafeInteger(c.end)||c.start<0||c.end<=c.start)return false;
  const keys=['open','high','low','close','volume','turnover'];
  if(keys.some(key=>typeof c[key]!=='string'||!/^\d+(\.\d+)?$/.test(c[key])||!Number.isFinite(Number(c[key]))))return false;
  const [open,high,low,close,volume,turnover]=keys.map(key=>Number(c[key]));
  return low>0&&open>=low&&close>=low&&high>=open&&high>=close&&volume>=0&&turnover>=0;
}
export function connectBybitMarket({category='linear',symbol,onData,onStatus=()=>{},WebSocketImpl=globalThis.WebSocket,interval='1',heartbeatMs=20000,timeoutMs=45000,bookTimeoutMs=15000,candleTimeoutMs=90000,maxMessageAgeMs=30000,maxFutureSkewMs=5000}={}) {
  if (!['spot','linear'].includes(category)||!/^[A-Z0-9]{2,30}$/.test(symbol)||typeof onData!=='function'||!WebSocketImpl) throw new TypeError('Invalid public stream configuration');
  if(!['1','3','5','15','30','60','120','240','360','720','D','W','M'].includes(interval)) throw new RangeError('Invalid candle interval');
  if (![heartbeatMs,timeoutMs,bookTimeoutMs,candleTimeoutMs,maxMessageAgeMs,maxFutureSkewMs].every(n=>Number.isFinite(n)&&n>0)) throw new RangeError('Invalid stream timing');
  const topics=['orderbook.50.'+symbol,'publicTrade.'+symbol,'kline.'+interval+'.'+symbol];
  if(category==='linear') topics.push('allLiquidation.'+symbol);
  let socket,timer,retry,stopped=false,attempt=0,generation=0;
  function connect(){
    if(stopped)return;
    const g=++generation;
    const book=createOrderbook(symbol);
    let ready=false, pendingBook=null;
    const startedAt=Date.now();
    let last=startedAt, bookLast=null, candleLast=null, subscribedAt=null, subscribed=false, ended=false;
    const active=()=>!stopped&&!ended&&g===generation;
    function lost(reason){
      if(!active())return;
      ended=true; clearInterval(timer);
      try{socket?.close();}catch{}
      onStatus({state:'unavailable',reason,category,symbol,generation:g});
      if(!stopped)retry=setTimeout(connect,Math.min(30000,1000*2**Math.min(attempt++,5)));
    }
    onStatus({state:'connecting',category,symbol,generation:g});
    if(!active())return;
    try{socket=new WebSocketImpl('wss://stream.bybit.com/v5/public/'+category);}catch{lost('connect');return;}
    timer=setInterval(()=>{
      if(!active())return;
      if(!subscribed && Date.now()-startedAt>timeoutMs){lost('subscription timeout');return;}
      if(Date.now()-last>timeoutMs){lost('timeout');return;}
      if(subscribed && Date.now()-(bookLast ?? subscribedAt)>bookTimeoutMs){lost('stale orderbook');return;}
      if(subscribed && Date.now()-(candleLast ?? subscribedAt)>candleTimeoutMs){lost('stale kline');return;}
      if(socket.readyState===1)try{socket.send(JSON.stringify({op:'ping'}));}catch{lost('heartbeat');}
    },heartbeatMs);
    socket.onopen=()=>{if(active())try{socket.send(JSON.stringify({op:'subscribe',args:topics}));}catch{lost('subscribe');}};
    socket.onmessage=event=>{
      if(!active())return;
      let msg;try{msg=JSON.parse(event.data);}catch{lost('invalid JSON');return;}
      if(!msg||typeof msg!=='object'){lost('invalid message');return;}
      last=Date.now();
      if(msg.op==='subscribe'){
        if(msg.success!==true){lost('subscription rejected');return;}
        if(subscribed)return;
        subscribed=true;subscribedAt=Date.now();onStatus({state:'subscribed',category,symbol,generation:g});
        if(active()&&pendingBook){
          const snapshot=pendingBook;
          pendingBook=null;
          if(Date.now()-snapshot.timestamp>maxMessageAgeMs){lost('market timestamp outside freshness window');return;}
          try{onData(snapshot);}catch{lost('consumer rejected payload');}
        }
        return;
      }
      if(!topics.includes(msg.topic)||(!subscribed&&msg.topic!==topics[0]))return;
      if(!Number.isSafeInteger(msg.ts)||msg.ts<=0||!msg.data||typeof msg.data!=='object'){lost('invalid payload');return;}
      const age=Date.now()-msg.ts;
      if(age>maxMessageAgeMs || age < -maxFutureSkewMs){lost('market timestamp outside freshness window');return;}
      if(msg.topic===topics[0]){
        try{
          const full=book.apply(msg.type,msg.data);
          if(!full)return;
          msg.data=full;msg.type='snapshot';bookLast=Date.now();
          if(candleLast!==null)attempt=0;
        }catch(error){const detail=error instanceof Error?error.message:'';const allowed=['invalid book metadata','snapshot required','out of order book','invalid book side','invalid level','zero snapshot level','empty or crossed book'];lost('invalid orderbook sequence or levels'+(allowed.includes(detail)?': '+detail:''));return;}
      }
      if(msg.topic===topics[2]) {
        if(!Array.isArray(msg.data)||!msg.data.length||msg.data.some(c=>!validKline(c,interval))){lost('invalid kline payload');return;}
        candleLast=Date.now();if(bookLast!==null)attempt=0;
      }
      const payload={category,symbol,topic:msg.topic,type:msg.type,timestamp:msg.ts,data:msg.data,generation:g};
      // Linear can send its initial snapshot and deltas before the acknowledgement.
      if(!subscribed){pendingBook=payload;return;}
      try{onData(payload);}catch{lost('consumer rejected payload');return;}
      if(active()&&!ready&&bookLast!==null&&candleLast!==null){ready=true;onStatus({state:'ready',category,symbol,generation:g});}
    };
    socket.onerror=()=>lost('socket error');
    socket.onclose=()=>lost('socket closed');
  }
  connect();
  return {close(){if(stopped)return;stopped=true;generation++;clearInterval(timer);clearTimeout(retry);try{socket?.close();}catch{}onStatus({state:'closed',category,symbol});}};
}
