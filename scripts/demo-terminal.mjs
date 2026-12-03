import {createServer} from 'node:http';
import {readFile, open, rename, rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {dirname, resolve} from 'node:path';
import {readDemoPositions, submitDemoExit, readDemoExit} from './bybit-demo-positions.mjs';
import {createDemoExitScenario} from './demo-exit-scenario.mjs';

const host='127.0.0.1';
const port=Number(process.env.TRADING_DEMO_PORT??3019);
if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Некорректный порт терминала.');
const address=host+':'+port;
const key=process.env.BYBIT_DEMO_API_KEY;
const secret=process.env.BYBIT_DEMO_API_SECRET;
const api={key,secret};
let scenario, lockFile, scenarioError='';
if(process.env.TRADING_DEMO_EXECUTION==='1'){
  if(!key||!secret||!process.env.TRADING_DEMO_STATE)throw Error('Для исполнения Demo укажите ключи и TRADING_DEMO_STATE.');
  const statePath=resolve(process.env.TRADING_DEMO_STATE);
  const accountHash=createHash('sha256').update(key).digest('hex');
  lockFile=await open(statePath+'.lock',constants.O_CREAT|constants.O_RDWR|constants.O_NONBLOCK|constants.O_NOFOLLOW,0o600);
  if(!(await lockFile.stat()).isFile()||spawnSync('flock',['-n','3'],{
    stdio:['ignore','ignore','ignore',lockFile.fd]
  }).status!==0)throw Error('Файл состояния занят или недоступен flock.');
  let saved=null;
  try{
    const file=await open(statePath,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    try{
      if(!(await file.stat()).isFile())throw Error('Некорректный файл состояния.');
      saved=JSON.parse(await file.readFile('utf8'));
      if(saved.accountHash!==accountHash||!saved.state||
         !['watching','submitted','settled','cancelled','position-changed'].includes(saved.state.status)){
        throw Error('Состояние не относится к этому Demo-ключу или повреждено.');
      }
    }finally{await file.close();}
  }catch(error){if(error.code!=='ENOENT')throw error;}
  async function save(state){
    const temp=statePath+'.'+randomBytes(8).toString('hex')+'.tmp';
    const file=await open(temp,'wx',0o600);
    try{
      try{
        await file.writeFile(JSON.stringify({accountHash,state}));
        await file.sync();
      }finally{await file.close();}
      await rename(temp,statePath);
      const folder=await open(dirname(statePath),'r');
      try{await folder.sync();}finally{await folder.close();}
    }finally{await rm(temp,{force:true});}
  }
  scenario=createDemoExitScenario({load:saved?.state??null,save,
    readPositions:()=>readDemoPositions(api),submitExit:order=>submitDemoExit(api,order),
    readExit:order=>readDemoExit(api,order)});
  let polling=false;
  setInterval(async()=>{
    if(polling)return;
    polling=true;
    try{await scenario.tick();scenarioError='';}
    catch{scenarioError='Сверка с Demo временно недоступна. Проверка повторится.';}
    finally{polling=false;}
  },3000).unref();
}

function scenarioView(){
  return {enabled:!!scenario,state:scenario?.view()??null,lookup:scenario?.readLookup()??null,warning:scenarioError};
}

async function parseBody(req){
  if(req.headers['content-type']!=='application/json')throw Error('Ожидается JSON.');
  let body='';
  for await(const chunk of req){
    body+=chunk;
    if(body.length>2048)throw Error('Слишком большой запрос.');
  }
  return JSON.parse(body);
}

let positionRequest;
function reply(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
}

const server=createServer(async(req,res)=>{
  if(req.headers.host!==address||(req.headers.origin&&req.headers.origin!=='http://'+address)||
      ['same-site','cross-site'].includes(req.headers['sec-fetch-site'])){
    return reply(res,403,{error:'Доступ разрешён из локального терминала.'});
  }
  if(req.url==='/api/demo/exit'){
    if(req.method==='GET')return reply(res,200,scenarioView());
    if(req.method!=='POST')return reply(res,405,{error:'Метод недоступен.'});
    if(req.headers.origin!=='http://'+address)return reply(res,403,{error:'Откройте локальный терминал.'});
    if(!scenario)return reply(res,403,{error:'Исполнение Demo выключено.'});
    try{
      const data=await parseBody(req);
      if(data.action==='arm')await scenario.arm(data);
      else if(data.action==='cancel')await scenario.cancel();
      else throw Error('Неизвестное действие.');
      return reply(res,200,scenarioView());
    }catch(error){return reply(res,400,{error:error instanceof SyntaxError?'Некорректный JSON.':error.message});}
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
});
server.once('close',()=>{
  if(lockFile)void lockFile.close().catch(()=>{});
});
server.listen(port,host,()=>console.log('Локальный терминал Bybit Demo: http://'+address));
