import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemoExitScenario} from '../scripts/demo-exit-scenario.mjs';
import {submitDemoExit} from '../scripts/bybit-demo-positions.mjs';

const original={id:'ESPORTSUSDT:2',symbol:'ESPORTSUSDT',side:'short',positionIdx:2,
 size:'1000',entryPrice:'0.0105',createdTime:'1000',markPrice:'0.0104',observedAt:10000};
const arm={positionId:original.id,expected:original,stop:0.012,target:0.009,minutes:60};

test('saves before sending a reduce-only exit for the remainder and reconciles after restart',async()=>{
 let saved=null,current={...original},attempts=0,reachable=true;
 const base={
  save:async state=>{saved=structuredClone(state);},
  readPositions:async()=>[current],
  submitExit:async order=>{
   attempts++;
   assert.equal(saved.status,'submitted');
   assert.equal(saved.orderLinkId,order.orderLinkId);
   assert.equal(order.size,'600');
   throw Error('Lost acknowledgement');
  },
  readExit:async()=>{
   if(!reachable)throw Error('offline');
   return {status:'PartiallyFilledCanceled',filled:'450'};
  },
  now:()=>10000
 };
 let scenario=createDemoExitScenario({...base,load:saved});
 await scenario.arm(arm);
 current={...current,size:'600',markPrice:'0.0089'};
 await assert.rejects(scenario.tick(),/Lost acknowledgement/);
 assert.equal(attempts,1);
 scenario=createDemoExitScenario({...base,load:saved});
 reachable=false;
 await assert.rejects(scenario.tick(),/offline/);
 current={...current,size:'150'};
 reachable=true;
 await scenario.tick();
 assert.equal(attempts,1);
 assert.equal(scenario.view().status,'settled');
 assert.equal(scenario.view().remaining,'150');
 assert.equal(scenario.view().order.filled,'450');
});

test('rejects a stale selection and stops if the watched position is replaced',async()=>{
 let current={...original,createdTime:'2000'};
 const scenario=createDemoExitScenario({
  save:async()=>{},readPositions:async()=>[current],submitExit:async()=>assert.fail('Unexpected order'),
  now:()=>10000
 });
 await assert.rejects(scenario.arm(arm),/изменилась/);
 current={...original};
 await scenario.arm(arm);
 current={...original,createdTime:'2000',markPrice:'0.008'};
 await scenario.tick();
 assert.equal(scenario.view().status,'position-changed');
});

test('the only order submitted is a market reduction on the selected Demo side and index',async()=>{
 const orderLinkId='demo-'+'7'.repeat(28);
 const request=async(url,options)=>{
  assert.equal(url.href,'https://api-demo.bybit.com/v5/order/create');
  assert.equal(options.method,'POST');
  assert.deepEqual(JSON.parse(options.body),{
   category:'linear',symbol:'ESPORTSUSDT',side:'Buy',positionIdx:2,qty:'600',
   orderType:'Market',reduceOnly:true,orderLinkId
  });
  return Response.json({retCode:0,result:{orderLinkId}});
 };
 await submitDemoExit({key:'fixture',secret:'fixture',request},{...original,size:'600',orderLinkId});
});

test('time limit waits for fresh market state and still submits only once',async()=>{
 let time=10000,current={...original},sent=0;
 const scenario=createDemoExitScenario({
  save:async()=>{},readPositions:async()=>[current],
  submitExit:async()=>{sent++;},readExit:async()=>null,now:()=>time
 });
 await scenario.arm({...arm,minutes:1});
 time+=60000;
 await scenario.tick();
 assert.equal(sent,0);
 current={...current,observedAt:time};
 await scenario.tick();
 await scenario.tick();
 assert.equal(sent,1);
 assert.equal(scenario.view().reason,'Лимит времени');
});

test('unresolved or inconsistent reconciliation preserves submission and never resends',async()=>{
 let order=null;
 let submissions=0;
 const scenario=createDemoExitScenario({
  save:async()=>{},readPositions:async()=>[current],submitExit:async()=>{submissions++;},
  readExit:async()=>order,now:()=>10000
 });
 let current={...original};
 await scenario.arm(arm);
 current={...current,markPrice:'0.008'};
 await scenario.tick();
 await scenario.tick();
 assert.equal(scenario.view().status,'submitted');
 assert.deepEqual(scenario.readLookup(),{status:'not-found'});
 order={status:'Filled',filled:'10',source:'history'};
 await assert.rejects(scenario.tick(),/Объём исполнения/);
 assert.equal(scenario.view().status,'submitted');
 assert.equal(submissions,1);
});
