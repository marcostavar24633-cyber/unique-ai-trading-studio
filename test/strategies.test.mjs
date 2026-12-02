import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTrade } from '../trading/strategies.mjs';

test('breakout requires a closed candle above the prior range', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(setupTrade(rows), null);
  rows.at(-1)[4] += 1;
  const signal = setupTrade(rows);
  assert.equal(signal.price, 161);
  assert.equal(signal.target, signal.price + 2 * signal.risk);
  assert.equal(setupTrade(rows.slice(0, 49)), null);
});

test('pullback waits for the price to cross back above EMA 20', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(setupTrade(rows, 'pullback'), null);
  rows[58] = [58, 158, 160, 143, 145, 10];
  assert.ok(setupTrade(rows, 'pullback'));
});

test('mean reversion requires a previous close below its band and a recovery below SMA 20', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100, 101, 99, 100, 10]);
  rows[58] = [58, 100, 101, 79, 80, 10];
  rows[59] = [59, 80, 98, 79, 97, 10];
  assert.equal(setupTrade(rows, 'meanReversion')?.price, 97);
  assert.equal(setupTrade(rows.slice(0, -1), 'meanReversion'), null);

  rows[59] = [59, 80, 83, 79, 82, 10];
  assert.equal(setupTrade(rows, 'meanReversion'), null);
  rows[59] = [59, 80, 101, 79, 100, 10];
  assert.equal(setupTrade(rows, 'meanReversion'), null);
});

test('volume breakout applies the previous 20 candles’ average without the signal candle', () => {
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  rows[38][5] = 1000;
  rows[59][5] = 15;
  assert.equal(setupTrade(rows, 'volumeBreakout'), null);

  rows[59][4] = 161;
  assert.equal(setupTrade(rows, 'volumeBreakout')?.price, 161);
  rows[59][5] = 14.99;
  assert.equal(setupTrade(rows, 'volumeBreakout'), null);

  for (const row of rows.slice(-21, -1)) row[5] = 0;
  rows[59][5] = 50;
  assert.equal(setupTrade(rows, 'volumeBreakout'), null);
});

test('strategy rejects malformed, duplicate and out-of-order candles', () => {
  const rows = Array.from({length:60}, (_,i)=>[i,100+i,102+i,99+i,101+i,10]);
  rows.at(-1)[4]=161;
  assert.ok(setupTrade(rows));
  for (const bad of [[59,159,161,158,161,Infinity],[58,159,161,158,161,10],[59,159,160,158,161,10],[59,159,161,158,161,-1]]) {
    assert.equal(setupTrade([...rows.slice(0,-1),bad]),null);
  }
});
