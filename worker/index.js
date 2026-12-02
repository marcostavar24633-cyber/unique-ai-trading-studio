import { ema, rsiSeries } from "../trading/analytics.mjs";
import { closedAt, normalizeBybitCandles, validateSnapshot } from "../trading/candles.mjs";

const symbols=new Set(["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","DOGEUSDT","ADAUSDT","AVAXUSDT","LINKUSDT","DOTUSDT","LTCUSDT"]);
const intervals=new Set(["1","5","15","60","240","D"]);
function spotKlineList(data,symbol){
 const result=data?.result;
 if(data?.retCode!==0||result?.symbol!==symbol||result?.category!=="spot"||!Array.isArray(result.list))return null;
 return result.list;
}
export default {async scheduled(event,env,ctx){ctx.waitUntil(scan(event,env))},async fetch(request,env){
const url=new URL(request.url);
const origin=request.headers.get("Origin");
const allowed=env.ALLOWED_ORIGIN||"https://marcostavar24633-cyber.github.io";
const headers={"Content-Type":"application/json","Access-Control-Allow-Origin":allowed,"Vary":"Origin","Cache-Control":"no-store"};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
if(origin&&origin!==allowed)return json({error:"Origin not allowed"},403);
if(request.method!=="GET")return json({error:"Method not allowed"},405);
if(url.pathname==="/health")return json({ok:true,provider:"Bybit",historyConfigured:!!env.SCAN_HISTORY,telegramConfigured:!!(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID)});
if(url.pathname==="/api/scanner/history"){if(!env.SCAN_HISTORY)return json({error:"History binding not configured"},503);try{const rows=await env.SCAN_HISTORY.prepare("SELECT id,symbol,candle,direction,rsi,trend,created_at,notified FROM signals ORDER BY candle DESC,id DESC LIMIT 100").all();const latest=await env.SCAN_HISTORY.prepare("SELECT * FROM scan_state WHERE id=1").first();return json({signals:rows.results,latest})}catch{return json({error:"History unavailable"},503)}}
if(url.pathname!=="/api/klines")return json({error:"Not found"},404);
const symbol=url.searchParams.get("symbol"),interval=url.searchParams.get("interval");
if(!symbols.has(symbol)||!intervals.has(interval))return json({error:"Invalid parameters"},400);
const rawLimit=url.searchParams.get("limit")??"100",end=url.searchParams.get("end");
const limit=Number(rawLimit);
if(!/^\d+$/.test(rawLimit)||limit<1||limit>1000||(end!==null&&(!/^\d{13}$/.test(end)||Number(end)>Date.now())))return json({error:"Invalid history parameters"},400);
const upstream=new URL("https://api.bybit.com/v5/market/kline");
upstream.search=new URLSearchParams({category:"spot",symbol,interval,limit:String(limit)});if(end!==null)upstream.searchParams.set("end",end);
try{
const res=await fetch(upstream,{signal:AbortSignal.timeout(10000),redirect:"error",cf:{cacheEverything:true,cacheTtl:15}});
if(!res.ok)return json({error:"Bybit unavailable",upstreamStatus:res.status},502);
const data=await res.json();
if(!spotKlineList(data,symbol))return json({error:"Bybit returned invalid data"},502);
return json(data);
}catch{return json({error:"Market data unavailable"},502);}
}};
async function scan(event,env){
 const end=event.scheduledTime, results=[];
 const duration=900000;
 const historyEnd=Math.floor(end/duration)*duration-1;
 for(const symbol of symbols){
 try{
 const u=new URL("https://api.bybit.com/v5/market/kline");
 u.search=new URLSearchParams({category:"spot",symbol,interval:"15",limit:"100",end:String(historyEnd)});
 const res=await fetch(u,{signal:AbortSignal.timeout(8000),redirect:"error"});
 if(!res.ok)throw Error("HTTP "+res.status);
 const list=spotKlineList(await res.json(),symbol);
 if(!list)throw Error("Bybit data");
 const rows=validateSnapshot(closedAt(normalizeBybitCandles(list),duration,end),duration,end);
 const closes=rows.map(row=>row[4]), v=rsiSeries(closes);
 const i=rows.length-3, signals=[];
 for(const [col,sign] of [[3,1],[2,-1]]){const pivot=j=>[-2,-1,1,2].every(k=>sign*(rows[j+k][col]-rows[j][col])>0);if(!pivot(i))continue;for(let j=i-1;j>=Math.max(16,i-60);j--){if(!pivot(j))continue;if(sign*(rows[i][col]-rows[j][col])<0&&sign*(v[i]-v[j])>=3)signals.push(sign===1?"bullish":"bearish");break}}
 const e20=ema(closes,20).at(-1),e50=ema(closes,50).at(-1),recent=rows.slice(-20);
 results.push({symbol,ok:true,candle:rows.at(-1)[0],rsi:v.at(-1),trend:e20>e50?"up":e20<e50?"down":"flat",support:Math.min(...recent.map(r=>r[3])),resistance:Math.max(...recent.map(r=>r[2])),signals});
 }catch(e){results.push({symbol,ok:false,error:String(e.message)})}
 }
 console.log(JSON.stringify({type:"market_scan",scheduledTime:end,results}));
 if(env.SCAN_HISTORY)await persist(env,end,results);
}

async function persist(env,end,results){
 const db=env.SCAN_HISTORY;
 await db.batch([db.prepare("CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY,symbol TEXT NOT NULL,candle INTEGER NOT NULL,direction TEXT NOT NULL,rsi REAL,trend TEXT,created_at INTEGER NOT NULL,notified INTEGER NOT NULL DEFAULT 0)"),db.prepare("CREATE TABLE IF NOT EXISTS scan_state (id INTEGER PRIMARY KEY,scheduled_at INTEGER,success_count INTEGER,error_count INTEGER)")]);
 const statements=[db.prepare("INSERT INTO scan_state VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET scheduled_at=excluded.scheduled_at,success_count=excluded.success_count,error_count=excluded.error_count WHERE excluded.scheduled_at>=scan_state.scheduled_at").bind(end,results.filter(r=>r.ok).length,results.filter(r=>!r.ok).length)];
 for(const r of results.filter(r=>r.ok))for(const direction of r.signals){const id=r.symbol+":"+r.candle+":"+direction;statements.push(db.prepare("INSERT OR IGNORE INTO signals(id,symbol,candle,direction,rsi,trend,created_at) VALUES(?,?,?,?,?,?,?)").bind(id,r.symbol,r.candle,direction,r.rsi,r.trend,end))}
 await db.batch(statements);
 if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_CHAT_ID)return;
 const pending=await db.prepare("SELECT * FROM signals WHERE notified=0 AND created_at>=? ORDER BY created_at LIMIT 10").bind(end-86400000).all();
 for(const s of pending.results){
 try{const res=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:s.symbol+" · RSI 15m · "+(s.direction==="bullish"?"Бычья":"Медвежья")+" дивергенция\nRSI: "+s.rsi.toFixed(1)+"\nПодтверждение: "+new Date(s.candle+900000).toISOString()+"\nАналитический сигнал, не торговый приказ."}),signal:AbortSignal.timeout(8000)});if(res.ok&&(await res.json()).ok)await db.prepare("UPDATE signals SET notified=1 WHERE id=?").bind(s.id).run();else console.warn("Telegram delivery failed",res.status)}catch{console.warn("Telegram delivery failed")}
 }
}
