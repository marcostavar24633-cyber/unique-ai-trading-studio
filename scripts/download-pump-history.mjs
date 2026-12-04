import {mkdir, writeFile} from 'node:fs/promises';

const directory = process.argv[2] ?? 'pump-data';
const end = Date.parse(process.argv[3] ?? new Date().toISOString().slice(0, 13) + ':00:00Z');
const days = Number(process.argv[4] ?? 30);
const hour = 3600000;
const cryptoOnly = process.argv[5] === '--crypto-only';
if (!Number.isInteger(days) || days < 1 || !Number.isFinite(end) || end % hour) throw Error('Expected aligned UTC end and positive day count');
const start = end - days * 24 * hour;
const base = process.env.BYBIT_PUBLIC_BASE ?? 'https://api.bybit.com';
await mkdir(directory, {recursive:true});

import {request,candles} from '../trading/bybit-pump-data.mjs';

const listings = new Map(), errors = [];
for (const status of ['Trading','Closed','Delivering']) {
  try {
    let cursor = '';
    const visited = new Set();
    do {
      if (visited.has(cursor)) throw Error('Repeated instrument cursor');
      visited.add(cursor);
      const result = await request('instruments-info', {status, limit:1000, ...(cursor && {cursor})});
      for (const instrument of result.list) {
        if ((!cryptoOnly || (['','innovation'].includes(instrument.symbolType??'') && !instrument.underlyingTicker)) &&
          instrument.contractType === 'LinearPerpetual' && instrument.quoteCoin === 'USDT' &&
          /^[A-Z0-9]+$/.test(instrument.symbol) && Number(instrument.launchTime) < end &&
          (!Number(instrument.deliveryTime) || Number(instrument.deliveryTime) > start)) listings.set(instrument.symbol,instrument);
      }
      cursor = result.nextPageCursor;
    } while (cursor);
  } catch (error) {
    errors.push({status,error:error.message});
  }
}
if (!listings.size) throw Error('Empty universe: ' + JSON.stringify(errors));
const instruments = [...listings.values()];
let index = 0;
const coverage = {};
await Promise.all(Array.from({length:10}, async () => {
  while (index < instruments.length) {
    const instrument = instruments[index++];
    const {symbol} = instrument;
    try {
      const rows = await candles('kline',symbol,60,start-26*hour,end);
      coverage[symbol] = rows.length;
      await writeFile(directory+'/'+symbol+'.json', JSON.stringify({instrument,rows}));
    } catch (error) {
      errors.push({symbol,error:error.message});
    }
  }
}));
await writeFile(directory+'/manifest.json',JSON.stringify({start,end,source:base,instruments:instruments.length,coverage,errors},null,2));
console.log(JSON.stringify({instruments:instruments.length,downloaded:Object.keys(coverage).length,errors:errors.length}));
