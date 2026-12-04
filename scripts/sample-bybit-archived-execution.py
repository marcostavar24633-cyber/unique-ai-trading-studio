"""Reconstruct BBO strictly before selected entries from Bybit daily order-book archives."""
import datetime
import json
import struct
import sys
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor

LIMIT = 24 * 1024 * 1024


def capture(key):
    symbol, day, entry = key
    depth = 500 if day < '2025-08-21' else 200
    url = f'https://quote-saver.bycsi.com/orderbook/linear/{symbol}/{day}_{symbol}_ob{depth}.data.zip'
    request = urllib.request.Request(url, headers={'Range': f'bytes=0-{LIMIT-1}'})
    with urllib.request.urlopen(request, timeout=20) as stream:
        header = stream.read(30)
        signature, method = header[:4], struct.unpack_from('<H', header, 8)[0]
        if signature != b'PK\x03\x04' or method != 8:
            raise ValueError('unsupported ZIP member')
        name, extra = struct.unpack_from('<HH', header, 26)
        stream.read(name + extra)
        decoder = zlib.decompressobj(-15)
        tail = b''
        bid, ask = {}, {}
        last = None
        consumed = 30 + name + extra
        while consumed < LIMIT:
            chunk = stream.read(min(65536, LIMIT-consumed))
            if not chunk:
                break
            consumed += len(chunk)
            lines = (tail + decoder.decompress(chunk)).split(b'\n')
            tail = lines.pop()
            for line in lines:
                if not line:
                    continue
                message = json.loads(line)
                time, data = message['ts'], message['data']
                if data['s'] != symbol:
                    raise ValueError('archive symbol mismatch')
                if time >= entry:
                    if last is None or entry-last > 10000 or not bid or not ask:
                        raise ValueError('no fresh quote before entry')
                    top_bid, top_ask = max(bid), min(ask)
                    if top_bid <= 0 or top_ask < top_bid:
                        raise ValueError('invalid reconstructed order book')
                    return dict(symbol=symbol,time=last,bid=top_bid,ask=top_ask,
                                entryTime=entry,askNotional=top_ask*ask[top_ask],
                                spreadBps=10000*(top_ask-top_bid)/((top_bid+top_ask)/2))
                if message['type'] == 'snapshot':
                    bid.clear()
                    ask.clear()
                elif message['type'] != 'delta' or last is None:
                    raise ValueError('missing initial snapshot or unexpected message')
                if last is not None and time < last:
                    raise ValueError('out-of-order archive message')
                for levels, side in [(bid,'b'),(ask,'a')]:
                    for price, size in data[side]:
                        price, size = float(price), float(size)
                        if size:
                            levels[price] = size
                        else:
                            levels.pop(price,None)
                last = time
            if decoder.eof:
                break
    raise ValueError('entry beyond the downloaded prefix')


def sample(key):
    try:
        return capture(key)
    except (OSError, ValueError, KeyError, struct.error, zlib.error) as error:
        print(json.dumps(dict(symbol=key[0],entryTime=key[2],reason=str(error))),file=sys.stderr)
        return None


with open(sys.argv[1]) as file:
    report = json.load(file)
limit = int(sys.argv[2]) if len(sys.argv)>2 else 8
picks = {}
# Prefer earlier UTC entries to keep the compressed-prefix sample bounded.
for run in report['runs']:
    trades = sorted(run['base']['trades'],key=lambda t:t['entryTime'] % 86400000)
    for trade in trades[:limit]:
        entry = trade['entryTime']
        day = datetime.datetime.fromtimestamp(entry/1000, datetime.timezone.utc).date().isoformat()
        picks[(trade['symbol'],day,entry)] = None
with ThreadPoolExecutor(max_workers=4) as executor:
    quotes = [quote for quote in executor.map(sample,picks) if quote is not None]
print(json.dumps(sorted(quotes,key=lambda quote:(quote['time'],quote['symbol'])),indent=2))
