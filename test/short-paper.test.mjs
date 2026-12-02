import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaper,defaults} from '../trading/paper.mjs';
import {sizeShort} from '../trading/risk.mjs';
const config={...defaults,balance:50};
const signal={side:'short',risk:2};
test('short sizing includes round-trip costs',()=>{
 const p=sizeShort(50,100,2,config);
 assert.ok(p.stop>p.entry && p.target<p.entry);
 const loss=p.qty*(p.stop*(1+config.slippage)*(1+config.fee)-p.entry*(1-config.fee));
 assert.ok(loss<=.25+1e-10);
});
test('short sizing rejects a stop already reached at the raw opening price',()=>{
 const settings={...config,slippage:0.01};
 assert.equal(sizeShort(50,100,0.5,settings),null);
 assert.equal(sizeShort(50,100,1,settings),null);
 assert.ok(sizeShort(50,100,2,settings).stop>100);
});
test('spot rejects short signals by default',()=>{
 const p=createPaper(config);p.step([0,100,101,99,100],signal);
 assert.equal(p.snapshot().position,null);
});
test('short profits on decline and restores checkpoint',()=>{
 const p=createPaper(config,undefined,{allowShort:true});
 p.step([0,100,101,99,100],signal);
 assert.equal(p.snapshot().position.side,'short');
 const restored=createPaper(config,p.save(),{allowShort:true});
 restored.step([300000,100,101,94,95]);
 assert.ok(restored.journal()[0].pnl>0);
 assert.ok(restored.snapshot().equity>50);
});
test('short stop wins when both levels touched',()=>{
 const p=createPaper(config,undefined,{allowShort:true});
 p.step([0,100,105,94,100],signal);
 assert.ok(p.journal()[0].pnl<0);
 assert.equal(p.journal()[0].reason,'Стоп');
});
test('short gap stop uses adverse opening price',()=>{
 const p=createPaper(config,undefined,{allowShort:true});
 p.step([0,100,101,99,100],signal);
 p.step([300000,110,111,109,110]);
 assert.ok(p.journal()[0].exitPrice>110);
 assert.equal(p.journal()[0].reason,'Стоп с гэпом');
});
