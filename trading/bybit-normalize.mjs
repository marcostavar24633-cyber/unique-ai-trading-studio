// Strict normalization for public Bybit V5 REST snapshots.
const fail = () => { throw new TypeError('Invalid Bybit market data'); };
function num(v, min = -Infinity) {
  if ((typeof v !== 'string' && typeof v !== 'number') || (typeof v === 'string' && !/^-?\d+(?:\.\d+)?$/.test(v))) fail();
  const n = Number(v); if (!Number.isFinite(n) || n < min) fail(); return n;
}
function positive(v) { const n = num(v, 0); if (!n) fail(); return n; }
function time(v) { if (typeof v === 'string' && !/^\d+$/.test(v)) fail(); const n = positive(v); if (!Number.isSafeInteger(n)) fail(); return n; }
function list(v) { if (!Array.isArray(v)) fail(); return v; }
export function normalizeBybit(kind, raw, category, symbol) {
  if (!['spot','linear'].includes(category) || !/^[A-Z0-9]{2,30}$/.test(symbol) || !raw || (raw.category !== undefined && raw.category !== category)) fail();
  if ((kind === 'openInterest' || kind === 'funding') && category !== 'linear') fail();
  const context = { category, symbol };
  if (kind === 'orderbook') {
    if (raw.s !== symbol) fail();
    const levels = (rows, sign) => {
      const out = list(rows).map(row => { if (!Array.isArray(row) || row.length !== 2) fail(); return { price: positive(row[0]), size: positive(row[1]) }; });
      if (!out.length || out.some((r,i) => i && sign * (r.price-out[i-1].price) <= 0)) fail();
      return out;
    };
    const bids = levels(raw.b,-1), asks = levels(raw.a,1);
    if (bids[0].price >= asks[0].price) fail();
    return {...context, timestamp: time(raw.ts), bids, asks};
  }
  if (!['trades','openInterest','funding'].includes(kind)) fail();
  if (kind === 'openInterest' && raw.symbol !== symbol) fail();
  if (kind === 'funding' && raw.symbol !== undefined && raw.symbol !== symbol) fail();
  const seen = new Set();
  const rows = list(raw.list).map(r => {
    if (!r || (r.symbol !== undefined && r.symbol !== symbol)) fail();
    let item;
    if (kind === 'trades') {
      if (r.symbol !== symbol || !['Buy','Sell'].includes(r.side) || typeof r.execId !== 'string' || !r.execId) fail();
      item = {id:r.execId, timestamp:time(r.time), side:r.side, price:positive(r.price), size:positive(r.size)};
    } else if (kind === 'openInterest') item = {timestamp:time(r.timestamp), openInterest:num(r.openInterest,0)};
    else {
      // Funding history can identify the market on each row instead of on the envelope.
      if (raw.symbol === undefined && r.symbol !== symbol) fail();
      item = {timestamp:time(r.fundingRateTimestamp), fundingRate:num(r.fundingRate)};
    }
    const key = item.id ?? item.timestamp;
    if (seen.has(key)) fail(); seen.add(key); return item;
  }).sort((a,b)=>a.timestamp-b.timestamp);
  const nextPageCursor = raw.nextPageCursor ?? '';
  if (typeof nextPageCursor !== 'string') fail();
  return {...context, rows, nextPageCursor};
}
