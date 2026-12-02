import {createHmac} from 'node:crypto';

const endpoint='https://api-demo.bybit.com/v5/position/list';
const receiveWindow='5000';
const positiveDecimal=value=>typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)&&Number.isFinite(Number(value))&&Number(value)>0;

export async function readDemoPositions({key,secret,request=fetch,now=Date.now}={}){
  if(typeof key!=='string'||!key||typeof secret!=='string'||!secret)throw Error('Нужны ключи Bybit Demo.');
  const positions=new Map(), seenCursors=new Set();
  let cursor='';
  do{
    const url=new URL(endpoint);
    url.search=new URLSearchParams({category:'linear',settleCoin:'USDT',limit:'200'});
    if(cursor)url.searchParams.set('cursor',cursor);
    const timestamp=String(now());
    const signature=createHmac('sha256',secret).update(timestamp+key+receiveWindow+url.searchParams.toString()).digest('hex');
    const response=await request(url,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{
        'X-BAPI-API-KEY':key,'X-BAPI-TIMESTAMP':timestamp,'X-BAPI-RECV-WINDOW':receiveWindow,'X-BAPI-SIGN-TYPE':'2','X-BAPI-SIGN':signature
      }
    });
    if(!response.ok)throw Error('Bybit Demo вернул HTTP '+response.status+'.');
    const data=await response.json();
    if(data?.retCode!==0){
      const code=Number.isSafeInteger(data?.retCode)?' (код '+data.retCode+')':'';
      throw Error('Bybit Demo отклонил запрос'+code+'.');
    }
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
        positionIdx:row.positionIdx,size:row.size,entryPrice:row.avgPrice});
    }
    cursor=result.nextPageCursor;
    if(cursor&&(seenCursors.has(cursor)||seenCursors.size>=20))throw Error('Не удалось завершить постраничное чтение позиций.');
    if(cursor)seenCursors.add(cursor);
  }while(cursor);
  return [...positions.values()];
}
