import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readDemoPositions, readDemoExit} from '../scripts/bybit-demo-positions.mjs';

const key='demo-key', secret='demo-secret', now=()=>1796196000000;
const long={symbol:'ESPORTSUSDT',side:'Buy',positionIdx:1,size:'1000',avgPrice:'0.010051'};
const short={...long,side:'Sell',positionIdx:2,size:'2000'};
const page=(list,nextPageCursor='')=>Response.json({retCode:0,result:{category:'linear',list,nextPageCursor}});

test('signs the read-only Demo endpoint and keeps hedge positions distinct across pages',async()=>{
 const calls=[];
 const positions=await readDemoPositions({key,secret,now,request:async(url,options)=>{
  calls.push(url.searchParams.get('cursor'));
  assert.equal(url.origin,'https://api-demo.bybit.com');
  assert.equal(url.pathname,'/v5/position/list');
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  const expected=createHmac('sha256',secret).update(now()+key+'5000'+url.searchParams.toString()).digest('hex');
  assert.equal(options.headers['X-BAPI-SIGN'],expected);
  return calls.length===1?page([long,{size:'0.0'}],'next&cursor=1'):page([short]);
 }});
 assert.deepEqual(calls,[null,'next&cursor=1']);
 assert.deepEqual(positions.map(({id,side,size})=>[id,side,size]),
  [['ESPORTSUSDT:1','long','1000'],['ESPORTSUSDT:2','short','2000']]);
 assert.equal(positions[0].entryPrice,'0.010051');
});

test('rejects duplicate positions, invalid sides, repeated cursors and upstream errors',async()=>{
 await assert.rejects(readDemoPositions({key,secret,request:async()=>page([long,long])}),/повтор позиции/);
 await assert.rejects(readDemoPositions({key,secret,request:async()=>page([{...long,side:'Sell'}])}),/некорректная/);
 await assert.rejects(readDemoPositions({key,secret,request:async()=>page([],'same')}),/постраничное/);
 await assert.rejects(readDemoPositions({key,secret,request:async()=>Response.json({retCode:10003,retMsg:secret})}),
  {message:'Bybit Demo отклонил запрос (код 10003).'});
});

test('reconciliation checks the exact Demo order in history if realtime has no match',async()=>{
 const orderLinkId='demo-'+'7'.repeat(28);
 const query={symbol:'ESPORTSUSDT',orderLinkId};
 const row={...query,orderStatus:'PartiallyFilledCanceled',cumExecQty:'450',reduceOnly:true};
 const paths=[];
 const order=await readDemoExit({key,secret,request:async(url,options)=>{
  paths.push(url.pathname);
  assert.equal(url.origin,'https://api-demo.bybit.com');
  assert.equal(url.searchParams.get('orderLinkId'),orderLinkId);
  assert.equal(options.method,'GET');
  return page(url.pathname.endsWith('/history')?[row]:[{...row,orderLinkId:'someone-else'}]);
 }},query);
 assert.deepEqual(paths,['/v5/order/realtime','/v5/order/history']);
 assert.deepEqual(order,{status:'PartiallyFilledCanceled',filled:'450',source:'history'});

 const realtime=await readDemoExit({key,secret,request:async(url)=>{
  assert.equal(url.pathname,'/v5/order/realtime');
  return page([row]);
 }},query);
 assert.equal(realtime.source,'realtime');
 await assert.rejects(readDemoExit({key,secret,request:async()=>page([{...row,reduceOnly:false}])},query),
  /Некорректное исполнение/);
});
