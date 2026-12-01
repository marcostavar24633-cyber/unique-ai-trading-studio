import test from 'node:test';
import assert from 'node:assert/strict';
import {strategyStability} from '../trading/strategy-stability.mjs';
const window=(i,strategy='base',ret=0.02,dd=0.03,trades=5)=>{
  const controlStart=1000+i*100,controlEnd=controlStart+100;
  return {controlStart,controlEnd,winner:strategy,control:strategy===null?null:{strategy,startTime:controlStart,endTime:controlEnd,returnFraction:ret,maxDrawdown:dd,closedTrades:trades}};
};
const report=windows=>({mode:'independent-windows',windows});
test('eligible strategy meets all evidence requirements',()=>{
  const result=strategyStability(report([window(0),window(1),window(2),window(3,null)]));
  assert.equal(result.rows.length,8);
  assert.equal(result.unselected,1);
  const row=result.rows[0];
  assert.equal(row.strategy,'base');
  assert.equal(row.eligible,true);
  assert.equal(row.closedTrades,15);
  assert.equal(row.positiveFraction,1);
  assert.deepEqual(row.reasons,[]);
});
test('unobserved strategies have missing metrics rather than zero performance',()=>{
  const result=strategyStability(report([window(0,null)]));
  for(const row of result.rows){
    assert.equal(row.eligible,false);
    assert.equal(row.meanReturn,null);
    assert.equal(row.worstDrawdown,null);
    assert.equal(row.positiveFraction,null);
    assert.deepEqual(row.reasons,['INSUFFICIENT_WINDOWS','INSUFFICIENT_TRADES']);
  }
});
test('negative performance and excessive drawdown disqualify sufficient samples',()=>{
  const result=strategyStability(report([window(0,'base',0.01,0.06),window(1,'base',-0.04),window(2,'base',-0.01)]));
  const row=result.rows.find(r=>r.strategy==='base');
  assert.equal(row.eligible,false);
  assert.deepEqual(row.reasons,['NONPOSITIVE_MEAN_RETURN','INSUFFICIENT_POSITIVE_WINDOWS','DRAWDOWN_LIMIT']);
});
test('eligibility takes precedence over high return from a small sample',()=>{
  const result=strategyStability(report([window(0,'adx',0.5),window(1),window(2),window(3)]));
  assert.equal(result.rows[0].strategy,'base');
  assert.equal(result.rows[0].eligible,true);
  assert.equal(result.rows.find(r=>r.strategy==='adx').eligible,false);
});
test('overlap, inconsistent identity and malformed evidence are rejected',()=>{
  const first=window(0),second=window(1);
  for(const invalid of [
    [first,first],
    [{...first,control:{...first.control,strategy:'adx'}}],
    [{...first,control:{...first.control,endTime:9999}}],
    [{...first,control:{...first.control,returnFraction:NaN}}],
    [{...first,control:{...first.control,maxDrawdown:1.1}}],
    [{...second,winner:null}]
  ])assert.throws(()=>strategyStability(report(invalid)),RangeError);
  assert.throws(()=>strategyStability(report([first]),{minWindows:0}),RangeError);
});
