import test from 'node:test';
import assert from 'node:assert/strict';
import {createOrderbook} from '../trading/bybit-book.mjs';
test('distinct decimal prices remain distinct and equivalent keys delete correctly',()=>{
 const book=createOrderbook('BTCUSDT');
 const snapshot=book.apply('snapshot',{s:'BTCUSDT',u:1,seq:1,b:[['1.00000000000000001','2'],['1.00000000000000002','3']],a:[['1.00000000000000003','1']]});
 assert.equal(snapshot.b.length,2);
 assert.equal(snapshot.b[0][0],'1.00000000000000002');
 const next=book.apply('delta',{s:'BTCUSDT',u:2,seq:2,b:[['01.000000000000000020','0.00']],a:[]});
 assert.deepEqual(next.b,[['1.00000000000000001','2']]);
});
