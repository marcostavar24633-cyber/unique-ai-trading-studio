import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, rsi, technical, divergences, structure, volumeSummary } from '../trading/analytics.mjs';

test('EMA seed, RSI bounds and ATR on a rising series', () => {
  assert.deepEqual(ema([1, 2, 3, 4], 3), [2, 3]);
  assert.equal(rsi(Array(15).fill(10)), 50);
  assert.equal(rsi(Array.from({ length: 15 }, (_, i) => i)), 100);
  assert.equal(rsi(Array(14).fill(10)), null);
  const rows = Array.from({ length: 60 }, (_, i) => [i, 100+i, 102+i, 99+i, 101+i, 10]);
  assert.equal(technical(rows).atr, 3);
});

test('appending candles cannot change previously confirmed divergences', () => {
  const rows = Array.from({ length: 150 }, (_, i) => {
    const price = 100 + 10 * Math.sin(i / 3) + i / 10;
    return [i, price, price+1, price-1, price, 10];
  });
  assert.deepEqual(divergences(rows.slice(0, 100)).signals,
    divergences(rows).signals.filter(signal => signal.confirmed < 100));
});

test('rolling VWAP and relative volume become available on their own window boundaries', () => {
  const rows = Array.from({ length: 20 }, (_, i) => [i, 10, 11, 9, 10, 2]);
  const latest = [20, 20, 21, 19, 20, 4];
  assert.equal(volumeSummary(rows.slice(0, 19)), 'Недостаточно данных');
  assert.equal(volumeSummary(rows), 'Скользящий VWAP 20: 10.00000 · относительный объём: —');
  assert.equal(volumeSummary([...rows, latest]), 'Скользящий VWAP 20: 10.95238 · относительный объём: 2.00x');
  assert.equal(volumeSummary(rows.map(row => [...row.slice(0, 5), 0])), 'Скользящий VWAP 20: — · относительный объём: —');
});

test('a structure break clears the preceding Order Block when no new candidate qualifies', () => {
  const highs = [10, 11, 12, 11, 10, 14, 15, 15, 16, 17, 18, 17, 16, 16, 17, 17, 20];
  const rows = highs.map((high, time) => [time, time === 4 ? 10 : high - 1, high, 8, high - 1, 1]);
  assert.match(structure(rows.slice(0, 6)), /^BOS вверх[\s\S]*Кандидат Order Block: 8 — 10 · свеча 4 · подтверждение 5 · без касания$/);
  assert.match(structure(rows.slice(0, -1)), /Кандидат Order Block: 8 — 10 · свеча 4 · подтверждение 5 · первое касание 6$/);
  assert.match(structure(rows), /^BOS вверх[\s\S]*Кандидат Order Block: —$/);
});

test('Order Block records its first later touch and invalidates on a close beyond the far edge', () => {
  const rows = [10, 11, 12, 11, 10, 14].map((high, time) =>
    [time, time === 4 ? 10 : high - 1, high, 8, high - 1, 1]);
  rows.push([6, 12, 13, 11, 12, 1]);
  assert.match(structure(rows), /без касания$/);
  rows.push([7, 11, 12, 10, 11, 1], [8, 10, 11, 7, 8, 1]);
  assert.match(structure(rows), /первое касание 7$/);
  rows.push([9, 8, 10, 7, 7.5, 1], [10, 9, 11, 8, 10, 1]);
  assert.match(structure(rows), /аннулирован 9$/);
});

test('CHoCH requires a confirmed close through the opposite pivot after a structure break', () => {
  const rows = [
    [0, 9, 10, 8, 9, 1], [1, 9, 11, 7, 9, 1], [2, 9, 12, 5, 9, 1],
    [3, 9, 11, 7, 9, 1], [4, 9, 10, 8, 9, 1], [5, 10, 14, 8, 13, 1],
    [6, 8, 10, 4, 7, 1], [7, 7, 8, 3, 4, 1],
  ];
  const label = count => structure(rows.slice(0, count), time => `T${time}`).split('\n').slice(0, 2);
  assert.equal(label(5)[0], 'Нет подтверждённого пробоя');
  assert.deepEqual(label(6), ['BOS вверх', 'Пробитый уровень: 12 · закрытие T5']);
  assert.deepEqual(label(7), label(6));
  assert.deepEqual(label(8), ['CHoCH вниз', 'Пробитый уровень: 5 · закрытие T7']);
});
