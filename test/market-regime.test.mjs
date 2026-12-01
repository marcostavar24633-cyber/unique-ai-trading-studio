import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRegime} from '../trading/market-regime.mjs';
const duration=60000,start=1700000040000,n=100;
const options={duration,cutoff:start+n*duration};
function rows(direction=0,width=1){
  return Array.from({length:n},(_,i)=>{
    const price=100+direction*i*0.4;
    const spread=typeof width==='function'?width(i):width;
    return [start+i*duration,price,price+spread,price-spread,price,10];
  });
}
test('rising and falling markets classify as opposite trends',()=>{
  const up=classifyRegime(rows(1),options),down=classifyRegime(rows(-1),options);
  assert.equal(up.available,true);
  assert.equal(down.available,true);
  assert.equal(up.regime,'uptrend');
  assert.equal(down.regime,'downtrend');
  assert.equal(up.asOf,options.cutoff);
});
test('flat market and expanding or contracting volatility are distinguished',()=>{
  assert.equal(classifyRegime(rows(),options).regime,'range');
  assert.equal(classifyRegime(rows(0,i=>i<86?1:5),options).volatility,'high');
  assert.equal(classifyRegime(rows(0,i=>i<86?5:0.2),options).volatility,'low');
  assert.equal(classifyRegime(rows(),options).volatility,'normal');
});
test('weak EMA separation prevents a confident trend classification',()=>{
  const result=classifyRegime(rows(1),{...options,minSeparation:0.9});
  assert.equal(result.regime,'transition');
});
test('unclosed candles do not influence regime classification',()=>{
  const original=classifyRegime(rows(1),options),extended=rows(1);
  extended.push([options.cutoff,10,10000,1,9000,100000]);
  assert.deepEqual(classifyRegime(extended,{...options,cutoff:options.cutoff+duration/2}),original);
});
test('missing, stale and invalid data return explicit unavailable state',()=>{
  const gap=rows();gap.splice(80,1);
  const invalid=rows();invalid[80][3]=-1;
  for(const input of [null,rows().slice(-63),rows().slice(0,-1),gap,invalid]){
    const result=classifyRegime(input,options);
    assert.equal(result.available,false);
    assert.equal(result.regime,null);
    assert.deepEqual(result.reasons,['CANDLE_DATA_UNAVAILABLE']);
  }
  assert.deepEqual(classifyRegime(rows(0,0),options).reasons,['INDICATOR_DATA_UNAVAILABLE']);
});
test('invalid thresholds are rejected',()=>{
  for(const change of [{rangeAdx:25},{trendAdx:101},{highVolatility:1},{lowVolatility:0},{minSeparation:NaN}]){
    assert.throws(()=>classifyRegime(rows(),{...options,...change}),RangeError);
  }
});
