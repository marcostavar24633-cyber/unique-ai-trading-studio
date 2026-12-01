import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioWalkForward} from '../trading/portfolio-walk-forward.mjs';
const duration=60000,start=1700000040000,n=213;
const make=()=>Object.fromEntries(['BTCUSDT','ETHUSDT'].map((symbol,j)=>[symbol,{category:'spot',symbol,rows:Array.from({length:n},(_,i)=>{
  const close=100+i*2+Math.sin(i*(j+1))*0.2;
  return [start+i*duration,close-0.2,close+0.3,close-0.4,close,10];
})}]));
const options={duration,cutoff:start+n*duration,trainBars:100,controlBars:30,minTrades:1,config:{fee:0,slippage:0}};
test('rolling windows use only preceding training and disjoint control periods',()=>{
  const result=portfolioWalkForward(make(),options);
  assert.equal(result.mode,'independent-windows');
  assert.equal(result.windows.length,2);
  assert.equal(result.unusedTailBars,3);
  assert.equal(result.windows[0].controlStart,start+150*duration);
  assert.equal(result.windows[0].controlEnd,result.windows[1].controlStart);
  for(const w of result.windows){
    assert.equal(w.controlStart-w.trainStart,100*duration);
    assert.equal(w.controlEnd-w.controlStart,30*duration);
    assert.equal(w.training.length,8);
    assert.ok(w.training.every(row=>row.endTime===w.controlStart));
    assert.equal(w.winner,w.training.find(row=>row.closedTrades>=1&&row.returnFraction>0)?.strategy??null);
    if(w.control){
      assert.equal(w.control.strategy,w.winner);
      assert.equal(w.control.startTime,w.controlStart);
      assert.equal(w.control.endTime,w.controlEnd);
    }
  }
  assert.ok(result.summary.selected>0);
});
test('changing later prices cannot affect a completed earlier control window',()=>{
  const original=portfolioWalkForward(make(),options),series=make();
  for(const item of Object.values(series))for(let i=180;i<n;i++){
    const t=item.rows[i][0];item.rows[i]=[t,20,21,19,20,10];
  }
  const changed=portfolioWalkForward(series,options);
  assert.deepEqual(changed.windows[0],original.windows[0]);
});
test('insufficient trading evidence produces unselected windows rather than fabricated returns',()=>{
  const result=portfolioWalkForward(make(),{...options,minTrades:10000});
  assert.equal(result.summary.selected,0);
  assert.equal(result.summary.unselected,2);
  assert.equal(result.summary.meanControlReturn,null);
  assert.equal(result.summary.positiveFraction,null);
  assert.equal(result.summary.worstControlDrawdown,null);
  assert.ok(result.windows.every(w=>w.control===null&&w.winner===null));
});
test('summary reflects only actual selected control windows',()=>{
  const result=portfolioWalkForward(make(),options);
  const controls=result.windows.flatMap(w=>w.control?[w.control]:[]);
  const positive=controls.filter(c=>c.returnFraction>0).length;
  assert.equal(result.summary.selected,controls.length);
  assert.equal(result.summary.positive,positive);
  assert.equal(result.summary.meanControlReturn,controls.reduce((s,c)=>s+c.returnFraction,0)/controls.length);
  assert.equal(result.summary.worstControlDrawdown,Math.max(...controls.map(c=>c.maxDrawdown)));
});
test('invalid settings, window budget and missing candles fail closed',()=>{
  for(const changes of [{maxWindows:1},{trainBars:19},{controlBars:19},{periods:1},{cutoff:options.cutoff-duration}]){
    assert.throws(()=>portfolioWalkForward(make(),{...options,...changes}),RangeError);
  }
  const series=make();series.ETHUSDT.rows.splice(210,1);
  assert.throws(()=>portfolioWalkForward(series,options),RangeError);
});
