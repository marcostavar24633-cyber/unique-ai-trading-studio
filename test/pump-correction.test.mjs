import test from 'node:test';
import assert from 'node:assert/strict';
import {pumpCorrection} from '../trading/pump-correction.mjs';
const duration=300000;
const rows=[100,101,102,110,106,108].map((p,i)=>[i*duration,p-0.5,p+0.5,p-1,p,10]);
const opts={duration,cutoff:6*duration,pumpBars:3,correctionBars:2};
test('confirmed correction after 10 percent pump',()=>{
 const s=pumpCorrection(rows,opts);
 assert.equal(s.side,'long');
 assert.equal(s.signalTime,6*duration);
 assert.equal(s.retracement,0.5);
});
test('unclosed candle cannot change signal',()=>{
 assert.deepEqual(pumpCorrection([...rows,[6*duration,108,200,1,150,10]],opts),pumpCorrection(rows,opts));
});
test('no entry without recovery confirmation',()=>{
 const copy=rows.map(r=>[...r]);
 copy[5]=[5*duration,106,106.5,105,106,10];
 assert.equal(pumpCorrection(copy,opts),null);
});
test('stale or missing candles rejected',()=>{
 assert.throws(()=>pumpCorrection(rows,{...opts,cutoff:7*duration}),RangeError);
 assert.throws(()=>pumpCorrection(rows.filter((_,i)=>i!==2),opts),RangeError);
});
