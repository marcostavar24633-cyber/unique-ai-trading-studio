import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrderFlow, summarizeBook, summarizeTrades } from '../trading/order-flow.mjs';

const symbol = 'BTCUSDT';
const book = { s: symbol, ts: 1000, b: [['99','3'],['98','1']], a: [['101','2']] };
const trades = [
  { symbol, execId: '1', time: '1001', side: 'Buy', size: '4' },
  { symbol, execId: '2', time: '1000', side: 'Sell', size: '1' },
];
test('book spread is relative to midpoint and depth imbalance is signed', () => {
  const result = summarizeBook(book, symbol);
  assert.equal(result.spreadBps, 200);
  assert.equal(result.imbalance, 1 / 3);
  assert.throws(() => summarizeBook({ ...book, a: [['98','1']] }, symbol), RangeError);
});

test('recent trade delta uses Bybit aggressor side and rejects duplicates', () => {
  assert.deepEqual(summarizeTrades(trades, symbol), { buy: 4, sell: 1, delta: 3, count: 2, from: 1000, to: 1001 });
  assert.throws(() => summarizeTrades([trades[0], trades[0]], symbol), RangeError);
});

test('book and trade availability are independent', async () => {
  const [bookResult, tradeResult] = await getOrderFlow(symbol, async url =>
    url.pathname.endsWith('/orderbook') ? Response.json({ retCode: 0, result: book }) :
      Response.json({}, { status: 403 }), 'spot', {now:()=>1000});
  assert.equal(bookResult.status, 'fulfilled');
  assert.equal(tradeResult.status, 'rejected');
});


test('stale book is rejected independently of fresh trades', async () => {
  const now=200000;
  const result=await getOrderFlow(symbol, async url => Response.json({retCode:0,result:url.pathname.endsWith('/orderbook')?book:{list:[{...trades[0],price:'100',time:String(now-1)}]}}),'spot',{now:()=>now});
  assert.equal(result[0].status,'rejected');
  assert.equal(result[1].status,'fulfilled');
});

test('future book and stale recent trade tape are rejected', async () => {
  const now=200000;
  const result=await getOrderFlow(symbol, async url => Response.json({retCode:0,result:url.pathname.endsWith('/orderbook')?{...book,ts:now+6000}:{list:[{...trades[0],price:'100'}]}}),'spot',{now:()=>now});
  assert.equal(result[0].status,'rejected');
  assert.equal(result[1].status,'rejected');
});

test('order flow rejects overflowing aggregate depth',()=>{
 assert.throws(()=>summarizeBook({s:'BTCUSDT',ts:1,b:[['99','1e308']],a:[['101','1e308']]},'BTCUSDT'),/Переполнение/);
});
