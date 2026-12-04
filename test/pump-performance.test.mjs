import test from 'node:test';
import assert from 'node:assert/strict';
import {pumpPerformance} from '../trading/pump-performance.mjs';
test('realized metrics and symbol ranking',()=>{
 const r=pumpPerformance([{type:'exit',symbol:'BTCUSDT',net:100,time:1},{type:'exit',symbol:'ETHUSDT',net:-55,time:2}],1000);
 assert.equal(r.realizedNet,45);
 assert.equal(r.realizedMaxDrawdown,.05);
 assert.equal(r.profitFactor,100/55);
 assert.equal(r.expectancy,22.5);
 assert.equal(r.symbols[0].symbol,'BTCUSDT');
 assert.equal(r.sharpeRatio,null);
});
test('empty journal does not fabricate ratios',()=>{
 const r=pumpPerformance([],1000);
 assert.equal(r.profitFactor,null);
 assert.equal(r.expectancy,null);
 assert.equal(r.realizedMaxDrawdown,0);
});
