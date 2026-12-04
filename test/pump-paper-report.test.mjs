import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {summarizePaper} from '../scripts/pump-paper-report.mjs';
function envelope(overrides={}){
 const payload=JSON.stringify({mode:'paper-only',wallet:1005,positions:[],lastTime:1000,journal:[{type:'exit',net:10,time:500,symbol:'BTCUSDT'},{type:'exit',net:-5,time:900,symbol:'ETHUSDT'}],...overrides});
 return {version:1,payload,sha256:createHash('sha256').update(payload).digest('hex')};
}
test('report calculates realized net and win rate',()=>{
 const r=summarizePaper(envelope(),2000);
 assert.equal(r.realizedNet,5);
 assert.equal(r.winRate,.5);
 assert.equal(r.performance.profitFactor,2);
 assert.equal(r.equityStatistics.sharpeRatio,null);
 assert.equal(r.status,'checkpoint-fresh');
});
test('stale and halted checkpoints are distinguished',()=>{
 assert.equal(summarizePaper(envelope(),70000).status,'stale');
 assert.equal(summarizePaper(envelope({halted:true}),70000).status,'halted');
});
test('corrupted checkpoint rejected',()=>{
 assert.throws(()=>summarizePaper({...envelope(),sha256:'bad'},2000),/checksum/);
});
