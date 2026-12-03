import {createHmac} from 'node:crypto';

const origin='https://api-demo.bybit.com';
const receiveWindow='5000';
const positiveDecimal=value=>typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)&&Number.isFinite(Number(value))&&Number(value)>0;

async function demoRequest({key,secret,request=fetch,now=Date.now},path,params,body){
  if(typeof key!=='string'||!key||typeof secret!=='string'||!secret)throw Error('Нужны ключи Bybit Demo.');
  const url=new URL(path,origin);
  url.search=new URLSearchParams(params);
  const payload=body?JSON.stringify(body):undefined;
  const timestamp=String(now());
  const signature=createHmac('sha256',secret)
    .update(timestamp+key+receiveWindow+(payload??url.searchParams.toString())).digest('hex');
  const response=await request(url,{
    method:body?'POST':'GET',body:payload,redirect:'error',signal:AbortSignal.timeout(10000),headers:{
      'X-BAPI-API-KEY':key,'X-BAPI-TIMESTAMP':timestamp,'X-BAPI-RECV-WINDOW':receiveWindow,
      'X-BAPI-SIGN-TYPE':'2','X-BAPI-SIGN':signature,...(body?{'Content-Type':'application/json'}:{})
    }
  });
  if(!response.ok)throw Error('Bybit Demo вернул HTTP '+response.status+'.');
  const data=await response.json();
  if(data?.retCode!==0){
    const code=Number.isSafeInteger(data?.retCode)?' (код '+data.retCode+')':'';
    throw Error('Bybit Demo отклонил запрос'+code+'.');
  }
  return data;
}

export async function readDemoPositions(options={}){
  const positions=new Map(), seenCursors=new Set();
  let cursor='';
  do{
    const params={category:'linear',settleCoin:'USDT',limit:'200'};
    if(cursor)params.cursor=cursor;
    const data=await demoRequest(options,'/v5/position/list',params);
    const result=data.result;
    if(result?.category!=='linear'||!Array.isArray(result.list)||typeof result.nextPageCursor!=='string'){
      throw Error('Некорректный ответ Bybit Demo.');
    }
    for(const row of result.list){
      if(typeof row?.size==='string'&&/^0+(?:\.0+)?$/.test(row.size))continue;
      if(typeof row?.symbol!=='string'||!/^[A-Z0-9]+USDT$/.test(row.symbol)||!['Buy','Sell'].includes(row.side)||
          ![0,1,2].includes(row.positionIdx)||(row.positionIdx===1&&row.side!=='Buy')||
          (row.positionIdx===2&&row.side!=='Sell')||!positiveDecimal(row.size)||!positiveDecimal(row.avgPrice)){
        throw Error('Получена некорректная открытая позиция.');
      }
      const id=row.symbol+':'+row.positionIdx;
      if(positions.has(id))throw Error('Bybit Demo вернул повтор позиции.');
      positions.set(id,{id,symbol:row.symbol,side:row.side==='Buy'?'long':'short',
        positionIdx:row.positionIdx,size:row.size,entryPrice:row.avgPrice,createdTime:row.createdTime,markPrice:row.markPrice,
        observedAt:data.time});
    }
    cursor=result.nextPageCursor;
    if(cursor&&(seenCursors.has(cursor)||seenCursors.size>=20))throw Error('Не удалось завершить постраничное чтение позиций.');
    if(cursor)seenCursors.add(cursor);
  }while(cursor);
  return [...positions.values()];
}

export async function submitDemoExit(options,{symbol,side,positionIdx,size,orderLinkId}){
  if(!/^[A-Z0-9]+USDT$/.test(symbol)||!['long','short'].includes(side)||![0,1,2].includes(positionIdx)||
     (positionIdx===1&&side!=='long')||(positionIdx===2&&side!=='short')||
     !positiveDecimal(size)||!/^demo-[a-f0-9]{28}$/.test(orderLinkId)){
    throw Error('Некорректная заявка на выход Demo.');
  }
  const body={category:'linear',symbol,side:side==='long'?'Sell':'Buy',positionIdx,qty:size,
    orderType:'Market',reduceOnly:true,orderLinkId};
  const data=await demoRequest(options,'/v5/order/create',{},body);
  if(data.result?.orderLinkId!==orderLinkId)throw Error('Bybit Demo не подтвердил идентификатор заявки.');
}

export async function readDemoExit(options,{symbol,orderLinkId}){
  if(!/^[A-Z0-9]+USDT$/.test(symbol)||!/^demo-[a-f0-9]{28}$/.test(orderLinkId)){
    throw Error('Некорректный идентификатор заявки Demo.');
  }
  const params={category:'linear',symbol,orderLinkId};
  for(const [path,source] of [['/v5/order/realtime','realtime'],['/v5/order/history','history']]){
    const data=await demoRequest(options,path,params);
    if(data.result?.category!=='linear'||!Array.isArray(data.result.list)){
      throw Error('Некорректный статус заявки Demo.');
    }
    const matches=data.result.list.filter(order=>order?.orderLinkId===orderLinkId&&order.symbol===symbol);
    if(matches.length>1)throw Error('Bybit Demo вернул повтор заявки.');
    const [row]=matches;
    if(!row)continue;
    if(row.reduceOnly!==true||typeof row.orderStatus!=='string'||!row.orderStatus||
       typeof row.cumExecQty!=='string'||!/^\d+(?:\.\d+)?$/.test(row.cumExecQty)||
       !Number.isFinite(Number(row.cumExecQty))){
      throw Error('Некорректное исполнение заявки Demo.');
    }
    return {status:row.orderStatus,filled:row.cumExecQty,source};
  }
  return null;
}
