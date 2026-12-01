import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeMarketStructure} from '../trading/market-structure.mjs';
const start=1700000040000,duration=60000;
const make=()=>Array.from({length:100},(_,i)=>{
  const close=100+Math.sin(i/3)*2+i*0.03;
  return [start+i*duration,close-0.2,close+0.5,close-0.5,close,10+(i%7)];
});
test('valid history returns structured pivots and explicit OHLCV limitations',()=>{
  const result=analyzeMarketStructure(make());
  assert.equal(result.available,true);
  assert.equal(result.asOf,start+99*duration);
  assert.ok(Array.isArray(result.pivots.highs));
  assert.ok(Array.isArray(result.pivots.lows));
  assert.ok(result.limitations.some(s=>s.includes('aggressor flow')));
});
test('three-candle gap and volume impulse are reported as heuristic proxies',()=>{
  const rows=make(),i=99;
  rows[i-2]=[rows[i-2][0],100,101,99,100,10];
  rows[i-1]=[rows[i-1][0],105,106,104,105,10];
  rows[i]=[rows[i][0],108,110,107,109,100];
  const result=analyzeMarketStructure(rows);
  assert.ok(result.signals.some(s=>s.type==='FVG'&&s.direction==='bullish'));
  assert.ok(result.signals.some(s=>s.type==='VOLUME_IMPULSE_PROXY'&&s.direction==='bullish'));
});
test('incomplete history and malformed candles fail closed',()=>{
  assert.deepEqual(analyzeMarketStructure(make().slice(0,10)).reasons,['INSUFFICIENT_HISTORY']);
  const invalid=make();invalid[30][3]=-1;
  assert.deepEqual(analyzeMarketStructure(invalid).reasons,['INVALID_CANDLE_HISTORY']);
});
test('invalid thresholds and malformed input configuration are rejected',()=>{
  for(const options of [{lookback:10},{pivotStrength:0},{equalLevelTolerance:0.1},{volumeWindow:2},{volumeMultiple:0}])
    assert.throws(()=>analyzeMarketStructure(make(),options),RangeError);
});

test('default lookback rejects 99 candles and accepts 100',()=>{
  const rows=make();
  assert.deepEqual(analyzeMarketStructure(rows.slice(0,99)).reasons,['INSUFFICIENT_HISTORY']);
  assert.equal(analyzeMarketStructure(rows).available,true);
  assert.equal(analyzeMarketStructure(rows.slice(0,80),{lookback:80}).available,true);
});
