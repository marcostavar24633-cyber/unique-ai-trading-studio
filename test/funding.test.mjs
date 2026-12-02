import test from 'node:test';
import assert from 'node:assert/strict';
import {fundingCashflow} from '../trading/funding.mjs';
test('positive funding transfers from longs to shorts',()=>{
 const p={qty:2,markPrice:100,rate:.001};
 assert.equal(fundingCashflow({...p,side:'long'}),-.2);
 assert.equal(fundingCashflow({...p,side:'short'}),.2);
 assert.equal(fundingCashflow({...p,side:'short',rate:-.001}),-.2);
 assert.throws(()=>fundingCashflow({...p,side:'short',rate:NaN}));
});
