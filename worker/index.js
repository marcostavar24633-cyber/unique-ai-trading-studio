const symbols=new Set(["BTCUSDT","ETHUSDT","SOLUSDT"]);
const intervals=new Set(["15","60","240","D"]);
export default {async fetch(request,env){
const url=new URL(request.url);
const origin=request.headers.get("Origin");
const allowed=env.ALLOWED_ORIGIN||"https://marcostavar24633-cyber.github.io";
const headers={"Content-Type":"application/json","Access-Control-Allow-Origin":allowed,"Vary":"Origin","Cache-Control":"no-store"};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
if(origin&&origin!==allowed)return json({error:"Origin not allowed"},403);
if(request.method!=="GET")return json({error:"Method not allowed"},405);
if(url.pathname==="/health")return json({ok:true,provider:"Bybit"});
if(url.pathname!=="/api/klines")return json({error:"Not found"},404);
const symbol=url.searchParams.get("symbol"),interval=url.searchParams.get("interval");
if(!symbols.has(symbol)||!intervals.has(interval))return json({error:"Invalid parameters"},400);
const upstream=new URL("https://api.bybit.com/v5/market/kline");
upstream.search=new URLSearchParams({category:"spot",symbol,interval,limit:"100"});
try{
const res=await fetch(upstream,{signal:AbortSignal.timeout(10000),cf:{cacheEverything:true,cacheTtl:15}});
if(!res.ok)return json({error:"Bybit unavailable",upstreamStatus:res.status},502);
const data=await res.json();
if(data.retCode!==0||!Array.isArray(data.result?.list))return json({error:"Bybit returned invalid data"},502);
return json(data);
}catch{return json({error:"Market data unavailable"},502);}
}};