// Opt-in, bounded public-feed integration probe. No orders or credentials.
import {connectBybitMarket} from '../trading/bybit-ws.mjs';
import {createLiveTrades} from '../trading/live-trades.mjs';
const category=process.argv[2]??'spot';
const symbol=process.argv[3]??'BTCUSDT';
if(!['spot','linear'].includes(category)||!/^[A-Z0-9]+USDT$/.test(symbol)||process.argv.length>4){
  throw Error('Usage: node scripts/bybit-ws-probe.mjs [spot|linear] [SYMBOLUSDT]');
}
if(typeof globalThis.WebSocket!=='function')throw Error('Native WebSocket required (Node 22+)');
let socket,stream,deadline,firstGeneration=null,forced=false,finished=false;
const observed=new Map();
let tape=createLiveTrades(symbol);
const Native=globalThis.WebSocket;
class ObservedSocket extends Native {
  constructor(url){super(url);socket=this;}
}
function finish(ok,reason){
  if(finished)return;
  finished=true;clearTimeout(deadline);
  console.log(JSON.stringify({ok,category,symbol,reason,generations:[...observed.entries()].map(([generation,topics])=>({generation,topics:[...topics]}))}));
  process.exitCode=ok?0:1;
  stream?.close();
}
function evaluate(generation){
  if(finished)return;
  const topics=observed.get(generation);
  if(!topics?.has('ready')||!topics.has('orderbook')||!topics.has('kline')||!topics.has('publicTrade'))return;
  if(!forced){
    firstGeneration=generation;forced=true;
    console.log('Forcing transport close after first observed ready generation');
    socket.close();
  }else if(generation>firstGeneration)finish(true,'fresh book, candle and trade after reconnect');
}
deadline=setTimeout(()=>finish(false,'deadline exceeded; public feed or reconnect unverified'),120000);
try{
  stream=connectBybitMarket({category,symbol,WebSocketImpl:ObservedSocket,
    onStatus(status){
      console.log(JSON.stringify(status));
      if(status.state==='connecting')tape=createLiveTrades(symbol);
      if(status.state==='ready'){
        const topics=observed.get(status.generation)??new Set();
        topics.add('ready');observed.set(status.generation,topics);evaluate(status.generation);
      }
    },
    onData(event){
      const topics=observed.get(event.generation)??new Set();
      const topic=event.topic.split('.')[0];
      if(topic==='publicTrade'){
        tape.ingest(event.data);
        if(!tape.summary())return;
      }
      topics.add(topic);observed.set(event.generation,topics);evaluate(event.generation);
    }
  });
}catch(error){finish(false,error.message);}
