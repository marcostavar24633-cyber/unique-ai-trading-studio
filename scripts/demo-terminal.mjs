import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {readDemoPositions} from './bybit-demo-positions.mjs';

const host='127.0.0.1';
const port=Number(process.env.TRADING_DEMO_PORT??3019);
if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Некорректный порт терминала.');
const address=host+':'+port;
const key=process.env.BYBIT_DEMO_API_KEY;
const secret=process.env.BYBIT_DEMO_API_SECRET;
let positionRequest;
function reply(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
}

createServer(async(req,res)=>{
  if(req.headers.host!==address||(req.headers.origin&&req.headers.origin!=='http://'+address)||
      ['same-site','cross-site'].includes(req.headers['sec-fetch-site'])){
    return reply(res,403,{error:'Доступ разрешён из локального терминала.'});
  }
  if(req.method!=='GET')return reply(res,405,{error:'Доступно только чтение.'});
  if(req.url==='/api/demo/positions'){
    if(!key||!secret)return reply(res,503,{error:'На локальном сервере не заданы ключи Bybit Demo.'});
    try{
      positionRequest??=readDemoPositions({key,secret}).finally(()=>{positionRequest=null;});
      return reply(res,200,{positions:await positionRequest});
    }catch(error){
      const message=error.message.startsWith('Bybit Demo')||error.message.startsWith('Получена')||
        error.message.startsWith('Некорректный ответ')||error.message.startsWith('Не удалось завершить')
        ?error.message:'Нет ответа от Bybit Demo.';
      return reply(res,502,{error:message});
    }
  }
  const staticPath=req.url==='/'?'index.html':/^\/trading\/[a-z0-9-]+\.mjs$/.test(req.url)?req.url.slice(1):null;
  if(!staticPath)return reply(res,404,{error:'Страница недоступна.'});
  try{
    const file=await readFile(new URL('../'+staticPath,import.meta.url));
    res.writeHead(200,{'Content-Type':staticPath.endsWith('.mjs')?'text/javascript; charset=utf-8':'text/html; charset=utf-8',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(file);
  }catch{return reply(res,404,{error:'Файл недоступен.'});}
}).listen(port,host,()=>console.log('Локальный терминал Bybit Demo: http://'+address));
