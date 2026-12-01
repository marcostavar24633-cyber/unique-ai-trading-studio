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
