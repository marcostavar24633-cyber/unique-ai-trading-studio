import test from 'node:test';
import assert from 'node:assert/strict';
import {connectBybitMarket} from '../trading/bybit-ws.mjs';

class Socket {
  static instances=[];
  constructor(url){this.url=url;this.readyState=1;this.sent=[];Socket.instances.push(this);}
  send(raw){this.sent.push(JSON.parse(raw));}
  close(){this.readyState=3;}
  receive(msg){this.onmessage({data:JSON.stringify(msg)});}
}
test('spot subscribes to candles without derivative liquidation topic',()=>{
  const stream=connectBybitMarket({category:'spot',symbol:'BTCUSDT',WebSocketImpl:Socket,onData:()=>{}});
  try {
    const s=Socket.instances.at(-1);s.onopen();
    assert.equal(s.url,'wss://stream.bybit.com/v5/public/spot');
    assert.deepEqual(s.sent[0].args,['orderbook.50.BTCUSDT','publicTrade.BTCUSDT','kline.1.BTCUSDT']);
  } finally {stream.close();}
});
test('heartbeat and book messages cannot hide a stalled candle stream',async()=>{
  const statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:()=>{},onStatus:s=>statuses.push(s),heartbeatMs:5,timeoutMs:1000,bookTimeoutMs:1000,candleTimeoutMs:15});
  try {
    const s=Socket.instances.at(-1);s.onopen();
    s.receive({op:'subscribe',success:true});
    s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type:'snapshot',data:{s:'BTCUSDT',u:1,seq:1,b:[['99','1']],a:[['101','1']]}});
    s.receive({op:'pong'});
    const deadline=Date.now()+500;
    while(!statuses.some(x=>x.reason==='stale kline')&&Date.now()<deadline) await new Promise(r=>setTimeout(r,5));
    assert.ok(statuses.some(x=>x.reason==='stale kline'));
  } finally {stream.close();}
});

test('book delta updates full snapshot and rejects regressive sequence',()=>{
  const events=[],statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    const send=(type,u,seq,b,a)=>s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type,data:{s:'BTCUSDT',u,seq,b,a}});
    send('snapshot',10,20,[['99','1'],['98','2']],[['101','1']]);
    send('delta',12,22,[['99','0'],['98','3']],[]);
    assert.deepEqual(events[1].data.b,[['98','3']]);
    assert.deepEqual(events[1].data.a,[['101','1']]);
    send('delta',12,22,[],[]);assert.equal(events.length,2);
    send('delta',11,21,[],[]);
    assert.ok(statuses.some(x=>x.state==='unavailable'));
  }finally{stream.close();}
});

test('book updates before subscription acknowledgement are retained without reaching consumers',()=>{
  const events=[],statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  try{
    const socket=Socket.instances.at(-1);
    socket.onopen();
    const send=(type,u,b,a)=>socket.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type,data:{s:'BTCUSDT',u,seq:u,b,a}});
    send('snapshot',10,[['99','1']],[['101','1']]);
    send('delta',11,[['99','2']],[]);
    assert.equal(events.length,0);
    assert.equal(statuses.at(-1).state,'connecting');
    socket.receive({op:'subscribe',success:true});
    assert.equal(events.length,1);
    assert.deepEqual(events[0].data.b,[['99','2']]);
    assert.deepEqual(events[0].data.a,[['101','1']]);
    send('delta',12,[],[['101','3']]);
    assert.equal(events.length,2);
    assert.deepEqual(events[1].data.b,[['99','2']]);
    assert.deepEqual(events[1].data.a,[['101','3']]);
  }finally{stream.close();}
});

test('delta without a fresh snapshot is rejected',()=>{
  const events=[],statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type:'delta',data:{s:'BTCUSDT',u:2,seq:2,b:[['99','1']],a:[['101','1']]}});
    assert.equal(events.length,0);
    assert.ok(statuses.some(x=>x.state==='unavailable'));
  }finally{stream.close();}
});

test('pong cannot keep an unacknowledged subscription alive',async()=>{
  const statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:()=>{},onStatus:x=>statuses.push(x),heartbeatMs:5,timeoutMs:30});
  let pump;
  try{
    const s=Socket.instances.at(-1);s.onopen();
    pump=setInterval(()=>s.receive({op:'pong'}),2);
    const deadline=Date.now()+500;
    while(!statuses.some(x=>x.reason==='subscription timeout')&&Date.now()<deadline) await new Promise(r=>setTimeout(r,5));
    assert.ok(statuses.some(x=>x.reason==='subscription timeout'));
  }finally{clearInterval(pump);stream.close();}
});

test('duplicate subscription acknowledgements do not restart freshness deadline',async()=>{
  const statuses=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:()=>{},onStatus:x=>statuses.push(x),heartbeatMs:5,timeoutMs:1000,bookTimeoutMs:30});
  let pump;
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    pump=setInterval(()=>s.receive({op:'subscribe',success:true}),2);
    const deadline=Date.now()+500;
    while(!statuses.some(x=>x.reason==='stale orderbook')&&Date.now()<deadline) await new Promise(r=>setTimeout(r,5));
    assert.ok(statuses.some(x=>x.reason==='stale orderbook'));
    assert.equal(statuses.filter(x=>x.state==='subscribed').length,1);
  }finally{clearInterval(pump);stream.close();}
});

test('old and future market timestamps are rejected before reaching consumers',()=>{
  for(const offset of [-31000,6000]){
    const statuses=[],events=[];
    const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
    try{
      const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
      s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now()+offset,type:'snapshot',data:{s:'BTCUSDT',u:1,seq:1,b:[['99','1']],a:[['101','1']]}});
      assert.equal(events.length,0);
      assert.ok(statuses.some(x=>x.reason==='market timestamp outside freshness window'));
    }finally{stream.close();}
  }
});
test('malformed kline cannot reach the consumer',()=>{
  const statuses=[],events=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    s.receive({topic:'kline.1.BTCUSDT',ts:Date.now(),data:[{interval:'5',confirm:true,start:100,end:200}]});
    assert.equal(events.length,0);
    assert.ok(statuses.some(x=>x.reason==='invalid kline payload'));
  }finally{stream.close();}
});

test('kline rejects non-decimal OHLCV strings before reaching the consumer',()=>{
  for(const [field,value] of [['open','0x64'],['volume','1e0'],['turnover',' 100 ']]){
    const statuses=[],events=[];
    const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
    try{
      const socket=Socket.instances.at(-1);
      socket.onopen();
      socket.receive({op:'subscribe',success:true});
      const now=Date.now();
      const start=Math.floor(now/60000)*60000;
      const candle={interval:'1',confirm:false,start,end:start+59999,open:'100',high:'101',low:'99',close:'100',volume:'1',turnover:'100'};
      candle[field]=value;
      socket.receive({topic:'kline.1.BTCUSDT',ts:now,data:[candle]});
      assert.equal(events.length,0);
      assert.equal(statuses.at(-1).reason,'invalid kline payload');
    }finally{stream.close();}
  }
});

test('readiness requires both book and candle payloads and is invalidated on disconnect',()=>{
  const statuses=[],events=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    assert.equal(statuses.some(x=>x.state==='ready'),false);
    s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type:'snapshot',data:{s:'BTCUSDT',u:1,seq:1,b:[['99','1']],a:[['101','1']]}});
    assert.equal(statuses.some(x=>x.state==='ready'),false);
    const start=Math.floor(Date.now()/60000)*60000;
    s.receive({topic:'kline.1.BTCUSDT',ts:Date.now(),type:'snapshot',data:[{interval:'1',confirm:false,start,end:start+59999,open:'100',high:'101',low:'99',close:'100',volume:'1',turnover:'100'}]});
    assert.equal(statuses.at(-1).state,'ready');
    assert.equal(statuses.at(-1).generation,events.at(-1).generation);
    s.onclose();
    assert.equal(statuses.at(-1).state,'unavailable');
    assert.equal(statuses.at(-1).generation,events.at(-1).generation);
  }finally{stream.close();}
});


test('invalid OHLCV or turnover cannot establish stream readiness',()=>{
  const invalid=[{open:'NaN'},{high:'99'},{low:'102'},{close:'0'},{volume:'-1'},{turnover:'Infinity'},{volume:''},{open:100},{low:'-1'},{turnover:'-1'}];
  for(const change of invalid){
    const statuses=[],events=[];
    const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
    try{
      const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
      s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type:'snapshot',data:{s:'BTCUSDT',u:1,seq:1,b:[['99','1']],a:[['101','1']]}});
      const start=Math.floor(Date.now()/60000)*60000;
      const candle={interval:'1',confirm:false,start,end:start+59999,open:'100',high:'101',low:'99',close:'100',volume:'1',turnover:'100',...change};
      s.receive({topic:'kline.1.BTCUSDT',ts:Date.now(),type:'snapshot',data:[candle]});
      assert.equal(events.length,1,JSON.stringify(change));
      assert.equal(statuses.some(x=>x.state==='ready'),false);
      assert.equal(statuses.at(-1).reason,'invalid kline payload');
    }finally{stream.close();}
  }
});

test('valid zero-volume flat candle is accepted',()=>{
  const events=[];
  const stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x)});
  try{
    const s=Socket.instances.at(-1);s.onopen();s.receive({op:'subscribe',success:true});
    const start=Math.floor(Date.now()/60000)*60000;
    s.receive({topic:'kline.1.BTCUSDT',ts:Date.now(),type:'snapshot',data:[{interval:'1',confirm:false,start,end:start+59999,open:'100',high:'100',low:'100',close:'100',volume:'0',turnover:'0'}]});
    assert.equal(events.length,1);
  }finally{stream.close();}
});

test('reconnect resubscribes and requires fresh book and candle; old socket is ignored',async()=>{
  const events=[],statuses=[];
  const stream=connectBybitMarket({category:'spot',symbol:'BTCUSDT',WebSocketImpl:Socket,onData:x=>events.push(x),onStatus:x=>statuses.push(x)});
  const ack=s=>{s.onopen();s.receive({op:'subscribe',success:true});};
  const book=(s,u,price)=>s.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type:'snapshot',data:{s:'BTCUSDT',u,seq:u,b:[[price,'1']],a:[['101','1']]}});
  const candle=s=>{const start=Math.floor(Date.now()/60000)*60000;s.receive({topic:'kline.1.BTCUSDT',ts:Date.now(),type:'snapshot',data:[{interval:'1',confirm:false,start,end:start+59999,open:'100',high:'101',low:'99',close:'100',volume:'1',turnover:'100'}]});};
  try{
    const first=Socket.instances.at(-1);ack(first);book(first,100,'99');candle(first);
    assert.equal(statuses.at(-1).state,'ready');
    first.onclose();
    assert.equal(statuses.at(-1).state,'unavailable');
    const deadline=Date.now()+3000;
    while(Socket.instances.at(-1)===first&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
    const second=Socket.instances.at(-1);assert.notEqual(second,first);
    ack(second);assert.deepEqual(second.sent[0],first.sent[0]);
    const count=events.length;
    book(first,101,'98');candle(first);first.onclose();
    assert.equal(events.length,count);
    book(second,1,'97');
    assert.deepEqual(events.at(-1).data.b,[['97','1']]);
    assert.equal(statuses.at(-1).state,'subscribed');
    candle(second);
    assert.equal(statuses.at(-1).state,'ready');
    assert.equal(statuses.at(-1).generation,2);
    assert.equal(events.at(-1).generation,2);
  }finally{stream.close();}
});


test('closing from unavailable status does not leave a reconnect timer',async()=>{
  let stream; const statuses=[];
  stream=connectBybitMarket({symbol:'BTCUSDT',WebSocketImpl:Socket,onData:()=>{},onStatus(status){statuses.push(status);if(status.state==='unavailable')stream.close();}});
  const first=Socket.instances.at(-1);
  try{first.onclose();assert.equal(statuses.at(-1).state,'closed');await new Promise(r=>setTimeout(r,1100));assert.equal(Socket.instances.at(-1),first);assert.equal(statuses.filter(s=>s.state==='connecting').length,1);}finally{stream.close();}
});

test('Linear reconstructs the book received before acknowledgement without publishing it early',()=>{
 const data=[],states=[];
 const stream=connectBybitMarket({category:'linear',symbol:'BTCUSDT',WebSocketImpl:Socket,
  onData:event=>data.push(event),onStatus:status=>states.push(status.state)});
 try{
  const socket=Socket.instances.at(-1);
  socket.onopen();
  const book=(type,u,b,a)=>socket.receive({topic:'orderbook.50.BTCUSDT',ts:Date.now(),type,
   data:{s:'BTCUSDT',u,seq:u,b,a}});
  book('snapshot',1,[['99','1']],[['101','1']]);
  book('delta',2,[['100','3']],[]);
  assert.equal(data.length,0);
  socket.receive({op:'subscribe',success:true});
  assert.deepEqual(states,['connecting','subscribed']);
  assert.equal(data.length,1);
  assert.deepEqual(data[0].data.b[0],['100','3']);
  assert.equal(data[0].type,'snapshot');
 }finally{stream.close();}
});
