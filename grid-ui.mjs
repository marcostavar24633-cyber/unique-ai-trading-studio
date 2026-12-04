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
let report, historyRows = [], snapshot, controller, comparison;

function options() {
  const values = new FormData(form);
  const number = key => Number(values.get(key));
  const percent = key => number(key) / 100;
  const config = Object.fromEntries(['lower', 'upper', 'steps', 'leverage', 'balance',
    'walletBalance', 'breakoutPauseSteps', 'fillThroughBps'].map(key => [key, number(key)]));
  for (const key of ['reserve', 'stopLoss', 'makerFee', 'takerFee', 'slippage']) config[key] = percent(key);
  config.takeProfit = values.get('takeProfit') === '' ? null : percent('takeProfit');
  if (values.get('maxOpenNotional') !== '') config.maxOpenNotional = number('maxOpenNotional');
  if (values.get('impulseRange') !== '') config.impulsePause = {
    range: percent('impulseRange'), calmBars: number('impulseCalmBars'),
  };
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
    next.impulseBarsRemaining > 0 ? 'Пауза после импульса · спокойных свечей до возобновления: ' + next.impulseBarsRemaining :
    next.mode === 'historical-paper' ? 'Прогон завершён' : 'Состояние на момент отчёта';
  $('reportInfo').textContent = state + ' · ' + date.format(next.from) + ' — ' + date.format(next.to) + ' (Баку)';
  const metrics = {
    'Капитал': amount(next.equity), 'P/L счёта': amount(next.accountPnl), 'P/L закрытых шагов': amount(next.gridPnl),
    'Макс. просадка': price(next.maxDrawdown * 100) + '%', 'Маржа / максимум': amount(next.margin ?? 0) + ' / ' + amount(next.maxMargin),
    'Комиссии': amount(next.fees), 'Funding списано': amount(next.fundingPaid), 'Закрытые циклы': next.cycles,
  };
  if (next.grid?.maxOpenNotional !== null && next.grid?.maxOpenNotional !== undefined) {
    metrics['Макс. экспозиция при входе'] = amount(next.maxEntryExposure);
    metrics['Отказы по лимиту'] = next.exposureBlocks;
  }
  if (next.grid?.impulsePause) metrics['Обнаружено импульсов'] = next.impulseCount;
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

const spacingLabel = { arithmetic: 'Арифметическая', geometric: 'Геометрическая' };

function variants(config, risk) {
  const count = new Set([config.steps, Math.max(2, Math.ceil(config.steps / 2)), Math.min(400, config.steps * 2)]);
  const leverage = new Set([config.leverage, Math.max(1, Math.floor(config.leverage / 2)),
    Math.min(Number(risk.maxLeverage), Math.floor(config.leverage * 2))]);
  return [...count].flatMap(steps => [...leverage].flatMap(level =>
    ['arithmetic', 'geometric'].map(spacing => ({ ...config, steps, leverage: level, spacing }))));
}

function renderComparison() {
  const { rows, data, history } = comparison;
  const sortBy = $('comparisonSort').value;
  const ranked = [...rows].sort((a, b) => {
    if (!a.metrics || !b.metrics) return Number(!!b.metrics) - Number(!!a.metrics);
    return sortBy === 'drawdown' ? a.metrics.drawdown - b.metrics.drawdown :
      b.metrics.pnl - a.metrics.pnl;
  });
  const body = $('comparisonRows');
  body.replaceChildren();
  for (const { config, settings, metrics, error } of ranked) {
    const row = body.insertRow();
    const values = [config.steps, price(config.leverage) + '×', spacingLabel[config.spacing],
      metrics ? amount(metrics.pnl) : '—', metrics ? price(metrics.drawdown * 100) + '%' : '—',
      metrics?.cycles ?? '—', error ?? (statuses[metrics.stopped] ?? 'Прогон завершён')];
    for (const value of values) row.insertCell().textContent = value;
    const actions = row.insertCell();
    if (!metrics) continue;
    const view = document.createElement('button');
    view.type = 'button';
    view.textContent = 'Отчёт';
    view.onclick = () => {
      show(replayFuturesGrid(settings, data.instrument, history), history.rows);
      $('reportTitle').scrollIntoView({ block: 'center' });
    };
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.textContent = 'Применить';
    apply.onclick = () => {
      for (const key of ['steps', 'leverage', 'spacing']) form.elements[key].value = config[key];
      $('status').textContent = 'Шаги, плечо и тип выбранного варианта перенесены в настройки.';
      $('settings').scrollIntoView({ block: 'center' });
    };
    actions.append(view, apply);
  }
  $('gridComparison').hidden = false;
}

async function compareVariants(candidates, data, history, signal) {
  const rows = [];
  for (const [index, candidate] of candidates.entries()) {
    signal.throwIfAborted();
    if (candidate.error) rows.push(candidate);
    else {
      const result = replayFuturesGrid(candidate.settings, data.instrument, history);
      rows.push({ ...candidate, metrics: { pnl: result.accountPnl, drawdown: result.maxDrawdown,
        cycles: result.cycles, stopped: result.stopped } });
    }
    $('status').textContent = 'Варианты · ' + (index + 1) + '/' + candidates.length;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  comparison = { rows, data, history };
  const accepted = rows.filter(row => row.metrics).length;
  $('comparisonInfo').textContent = accepted + ' из ' + rows.length + ' прошли проверку. ' +
    (history ? data.instrument.symbol + ' · ' + date.format(history.start) + ' — ' + date.format(history.end) +
      ' (Баку). Для всех вариантов использован один период.' : 'История не загружалась.');
  renderComparison();
}

$('comparisonSort').addEventListener('change', () => { if (comparison) renderComparison(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (controller) return;
  const compare = event.submitter === $('compareGrid');
  controller = new AbortController();
  const { signal } = controller;
  $('runGrid').disabled = true;
  $('compareGrid').disabled = true;
  $('snapshotFile').disabled = true;
  $('cancelGrid').hidden = false;
  try {
    const { config, days, symbol } = options();
    const data = snapshot ?? await marketRules(symbol, signal);
    if (snapshot && snapshot.instrument.symbol !== symbol) throw Error('Контракт отличается от загруженного снимка.');
    const candidates = compare ? variants(config, data.risk).map(candidate => {
      try { return { config: candidate, settings: checkedPlan(candidate, data).settings }; }
      catch (error) { return { config: candidate, error: error.message }; }
    }) : [{ config, ...checkedPlan(config, data) }];
    const history = candidates.every(candidate => candidate.error) ? null : data.history ?? await downloadLinearResearchHistory({
      symbol, days, intervalMinutes: 5, fundingIntervalMinutes: data.instrument.fundingInterval, signal,
      onProgress: (stage, count, total) => {
        $('status').textContent = stage === 'funding' ? 'Получаем funding…' :
          (stage === 'candles' ? 'Свечи' : 'Mark Price') + ' · ' + count + '/' + total;
      },
    });
    if (compare) await compareVariants(candidates, data, history, signal);
    else show(replayFuturesGrid(candidates[0].settings, data.instrument, history), history.rows);
    $('status').textContent = 'Расчёт завершён.';
  } catch (error) { $('status').textContent = signal.aborted ? 'Загрузка отменена.' : error.message; }
  finally {
    controller = null;
    $('runGrid').disabled = false;
    $('compareGrid').disabled = false;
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
