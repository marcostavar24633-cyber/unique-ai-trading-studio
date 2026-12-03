import test from 'node:test';
import assert from 'node:assert/strict';
import {createPumpScanner} from '../trading/pump-scanner.mjs';
const instrument=symbol=>({symbol,status:'Trading',contractType:'LinearPerpetual',settleCoin:'USDT'});
const response=result=>({ok:true,json:async()=>({retCode:0,result:{category:'linear',...result}})});
test('paginates and filters active USDT perpetuals',async()=>{
 const scanner=createPumpScanner(async url=>response(url.searchParams.has('cursor')?
 {list:[instrument('ETHUSDT'),instrument('BTCUSDT')]}:
 {list:[instrument('BTCUSDT'),{...instrument('OTHER'),settleCoin:'USDC'}],nextPageCursor:'next'}));
 assert.deepEqual(await scanner.universe(),['BTCUSDT','ETHUSDT']);
});
test('failed market does not silently disappear',async()=>{
 const scanner=createPumpScanner(async url=>url.pathname.endsWith('instruments-info')?
 response({list:[instrument('BTCUSDT'),instrument('ETHUSDT')]}):{ok:false,status:403});
 const result=await scanner.scan({cutoff:1800000,limit:1});
 assert.equal(result.total,2);
 assert.equal(result.attempted,1);
 assert.equal(result.nextOffset,1);
 assert.equal(result.errors[0].symbol,'BTCUSDT');
 assert.equal(result.signals.length,0);
});
test('repeated cursor rejects incomplete universe',async()=>{
 const scanner=createPumpScanner(async()=>response({list:[],nextPageCursor:'repeat'}));
 await assert.rejects(scanner.universe(),/cursor/);
});
