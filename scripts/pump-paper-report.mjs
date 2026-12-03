import {pumpPerformance} from '../trading/pump-performance.mjs';
import {equityStatistics} from '../trading/pump-equity.mjs';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {crossMarginSnapshot} from '../trading/cross-margin-research.mjs';
export function summarizePaper(envelope,now=Date.now(),{initialWallet=1000}={}){
 if(envelope.version!==1||typeof envelope.payload!=='string'||createHash('sha256').update(envelope.payload).digest('hex')!==envelope.sha256)throw new Error('Invalid checkpoint checksum');
 const s=JSON.parse(envelope.payload);
 if(s.mode!=='paper-only'||!Number.isSafeInteger(s.lastTime)||s.lastTime>now||!Array.isArray(s.journal)||!Array.isArray(s.positions)||!Number.isFinite(s.wallet))throw new Error('Invalid checkpoint state');
 const exits=s.journal.filter(e=>e.type==='exit');
 if(exits.some(e=>!Number.isFinite(e.net)))throw new Error('Invalid realized PnL');
 const ageMs=now-s.lastTime;
 const margin=crossMarginSnapshot({wallet:Math.max(0,s.wallet),positions:s.positions});
 return {mode:s.mode,status:s.halted?'halted':ageMs>60000?'stale':s.scanError?'degraded':'checkpoint-fresh',
 ageMs,wallet:s.wallet,equity:margin.equity+Math.min(0,s.wallet),openPositions:s.positions.length,
 closedTrades:exits.length,realizedNet:exits.reduce((a,e)=>a+e.net,0),
 winRate:exits.length?exits.filter(e=>e.net>0).length/exits.length:null,
 performance:pumpPerformance(s.journal,initialWallet),
 equityStatistics:equityStatistics(s.equityHistory??[]),
 equityMaxDrawdown:s.equityMaxDrawdown??null,
 scanError:s.scanError??null,markFreshness:'not independently verified'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const path=process.argv[2]??process.env.PUMP_STATE_PATH;
 if(!path)throw new Error('Provide checkpoint path');
 const report=summarizePaper(JSON.parse(await readFile(path,'utf8')));
 console.log(JSON.stringify(report,null,2));
 if(report.status!=='checkpoint-fresh')process.exitCode=2;
}
