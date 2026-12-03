import test from 'node:test';
import assert from 'node:assert/strict';
import {runPumpCycle} from '../trading/pump-pipeline.mjs';
const now=1800000;
const account={wallet:1000,positions:[]};
function scanner(fail=false){
 return {universe:async()=>['BTCUSDT','ETHUSDT'],scan:async({offset,cutoff})=>({
 cutoff,total:2,attempted:1,nextOffset:offset===0?1:null,
 signals:offset===0?[{symbol:'BTCUSDT',side:'long',signalTime:now,referencePrice:100,pumpPct:12}]:[],
 errors:offset===1&&fail?[{symbol:'ETHUSDT',error:'HTTP 403'}]:[]
 })};
}
test('complete cycle produces virtual plan without mutating account',async()=>{
 const result=await runPumpCycle(account,{scanner:scanner(),clock:()=>now,batchSize:1});
 assert.equal(result.plan.accepted.length,1);
 assert.equal(result.plan.accepted[0].qty,5);
 assert.equal(account.positions.length,0);
});
test('partial data blocks all entries',async()=>{
 const result=await runPumpCycle(account,{scanner:scanner(true),clock:()=>now,batchSize:1});
 assert.equal(result.plan.accepted.length,0);
 assert.equal(result.plan.rejected[0].reason,'incomplete-scan');
});
