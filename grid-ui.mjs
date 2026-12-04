import { replayFuturesGrid } from './trading/futures-grid.mjs';
import { checkedPlan, marketRules } from './trading/futures-grid-market.mjs';
import { downloadLinearResearchHistory } from './trading/history-download.mjs';

const $ = id => document.getElementById(id);
const form = $('settingsForm');
const decimal = new Intl.NumberFormat('ru-RU', { maximumSignificantDigits: 9 });
const money = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Baku', dateStyle: 'short', timeStyle: 'short' });
const price = value => decimal.format(value);
const amount = value => money.format(value) + ' USDT';
const statuses = {
  grid: 'Цикл сетки', stop_loss: 'Stop Loss', take_profit: 'Take Profit', liquidation_model: 'Модельная ликвидация',
};
let report, historyRows = [], snapshot, controller;

function options() {
  const values = new FormData(form);
  const number = key => Number(values.get(key));
  const percent = key => number(key) / 100;
  const config = Object.fromEntries(['lower', 'upper', 'steps', 'leverage', 'balance',
    'walletBalance', 'breakoutPauseSteps'].map(key => [key, number(key)]));
  for (const key of ['reserve', 'stopLoss', 'makerFee', 'takerFee', 'slippage']) config[key] = percent(key);
  config.takeProfit = values.get('takeProfit') === '' ? null : percent('takeProfit');
  config.direction = values.get('direction');
  config.spacing = values.get('spacing');
  if (values.get('trailing')) config.trailing = {
    direction: values.get('trailing'), min: number('trailingMin'), max: number('trailingMax'),
  };
  return { config, days: number('days'), symbol: values.get('symbol').toUpperCase() };
}

function table(id, rows, empty) {
  const body = $(id);
  body.replaceChildren();
  if (!rows.length && empty) {
    const cell = body.insertRow().insertCell();
    cell.textContent = empty;
    cell.colSpan = 5;
    return;
  }
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
}

function draw() {
  const chart = $('gridChart');
  if (chart.hidden || !report) return;
  const css = chart.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  chart.width = Math.round(css.width * scale);
  chart.height = Math.round(css.height * scale);
  const ctx = chart.getContext('2d');
  ctx.scale(scale, scale);
  const points = historyRows.map(row => row[4]);
  const levels = report.levels ?? report.grid.levels;
  const minimum = Math.min(...points, levels[0]);
  const maximum = Math.max(...points, levels.at(-1));
  const y = value => 12 + (maximum - value) / (maximum - minimum) * (css.height - 24);
  ctx.strokeStyle = '#7963af';
  ctx.setLineDash([6, 4]);
  for (const level of [levels[0], levels.at(-1)]) {
    ctx.beginPath(); ctx.moveTo(0, y(level)); ctx.lineTo(css.width, y(level)); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = '#e2ccff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  points.forEach((value, index) => {
    const x = index / (points.length - 1) * css.width;
    if (index === 0) ctx.moveTo(x, y(value)); else ctx.lineTo(x, y(value));
  });
  ctx.stroke();
}

function show(next, rows = []) {
  const levels = next?.levels ?? next?.grid?.levels;
  if (!['historical-paper', 'forward-paper'].includes(next?.mode) || !/^[A-Z0-9]+USDT$/.test(next.symbol) ||
      !Array.isArray(levels) || levels.length < 2 || levels.length > 401 ||
      !levels.every(value => Number.isFinite(value) && value > 0) ||
      ![next.from, next.to, next.equity, next.accountPnl, next.gridPnl, next.maxDrawdown,
        next.maxMargin, next.fees, next.fundingPaid].every(Number.isFinite) ||
      !Array.isArray(next.openPositions) || !Array.isArray(next.journal)) throw Error('Неверный формат отчёта Grid.');
  const pause = next.breakoutPause;
  $('reportTitle').textContent = next.symbol + ' · ' + (next.mode === 'historical-paper' ? 'Исторический прогон' : 'Paper Trading');
  const state = next.stopped ? 'Остановлен · ' + (statuses[next.stopped] ?? next.stopped) :
    pause ? 'Пауза · возврат к ' + (pause.level === null ? 'коридору' : price(pause.level)) :
    next.mode === 'historical-paper' ? 'Прогон завершён' : 'Состояние на момент отчёта';
  $('reportInfo').textContent = state + ' · ' + date.format(next.from) + ' — ' + date.format(next.to) + ' (Баку)';
  const metrics = {
    'Капитал': amount(next.equity), 'P/L счёта': amount(next.accountPnl), 'P/L закрытых шагов': amount(next.gridPnl),
    'Макс. просадка': price(next.maxDrawdown * 100) + '%', 'Маржа / максимум': amount(next.margin ?? 0) + ' / ' + amount(next.maxMargin),
    'Комиссии': amount(next.fees), 'Funding списано': amount(next.fundingPaid), 'Закрытые циклы': next.cycles,
  };
  $('metrics').replaceChildren(...Object.entries(metrics).map(([label, value]) => {
    const container = document.createElement('div'), term = document.createElement('dt'), data = document.createElement('dd');
    term.textContent = label;
    data.textContent = value;
    container.append(term, data);
    return container;
  }));
  table('levels', levels.map((value, index) => [index + 1, price(value)]));
  table('positions', next.openPositions.map(lot => [lot.side === 1 ? 'Long' : 'Short', price(lot.entry), price(lot.target), amount(lot.margin)]), 'Позиции отсутствуют');
  table('journal', next.journal.slice(-250).reverse().map(lot => [
    date.format(lot.exitTime), price(lot.entry), price(lot.exit), statuses[lot.reason] ?? lot.reason, amount(lot.pnl),
  ]), 'Сделок пока нет');
  const events = [
    ...(next.shifts ?? []).map(event => [event.time, event.direction === 'up' ? 'Сдвиг вверх' : 'Сдвиг вниз', event.added.map(price).join(' – ')]),
    ...(next.pauseEvents ?? []).map(event => [event.resumedAt ?? event.pausedAt, event.event === 'paused' ? 'Пауза' : 'Возобновление', event.level === null ? 'Коридор' : price(event.level)]),
  ].sort((a, b) => b[0] - a[0]);
  table('events', events.slice(0, 250).map(([time, ...extra]) => [date.format(time), ...extra]), 'Событий пока нет');
  report = next;
  historyRows = rows;
  $('gridDetails').hidden = false;
  $('gridChart').hidden = rows.length < 2;
  $('exportGrid').disabled = false;
  draw();
}

$('snapshotFile').addEventListener('change', async event => {
  snapshot = null;
  try {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) throw Error('Допустимо до 30 МБ.');
    const data = JSON.parse(await file.text());
    if (data.mode) {
      show(data);
      $('status').textContent = 'Отчёт открыт.';
      return;
    }
    if (!data.instrument || !data.history || !data.risk) throw Error('Ожидается снимок CLI capture или отчёт paper-status.');
    snapshot = data;
    form.elements.symbol.value = data.instrument.symbol;
    $('status').textContent = 'Снимок загружен. Установите параметры и запустите прогон.';
  } catch (error) { $('status').textContent = error.message; }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (controller) return;
  controller = new AbortController();
  const { signal } = controller;
  $('runGrid').disabled = true;
  $('snapshotFile').disabled = true;
  $('cancelGrid').hidden = false;
  try {
    const { config, days, symbol } = options();
    const data = snapshot ?? await marketRules(symbol, signal);
    const { settings } = checkedPlan(config, data);
    if (snapshot && snapshot.instrument.symbol !== symbol) throw Error('Контракт отличается от загруженного снимка.');
    const history = data.history ?? await downloadLinearResearchHistory({
      symbol, days, intervalMinutes: 5, fundingIntervalMinutes: data.instrument.fundingInterval, signal,
      onProgress: (stage, count, total) => {
        $('status').textContent = stage === 'funding' ? 'Получаем funding…' :
          (stage === 'candles' ? 'Свечи' : 'Mark Price') + ' · ' + count + '/' + total;
      },
    });
    show(replayFuturesGrid(settings, data.instrument, history), history.rows);
    $('status').textContent = 'Расчёт завершён.';
  } catch (error) { $('status').textContent = signal.aborted ? 'Загрузка отменена.' : error.message; }
  finally {
    controller = null;
    $('runGrid').disabled = false;
    $('snapshotFile').disabled = false;
    $('cancelGrid').hidden = true;
  }
});
$('cancelGrid').onclick = () => controller?.abort();
$('exportGrid').onclick = () => {
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = report.symbol + '-grid.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
window.addEventListener('resize', draw);
