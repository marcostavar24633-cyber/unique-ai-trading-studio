// Reconstruct public Bybit depth snapshots; never reuse state across connections.
export function createOrderbook(symbol, depth=50) {
  let state=null;
  function apply(type,data) {
    try {
      if(!data || data.s!==symbol || !Number.isSafeInteger(data.u) || data.u<1 || !Number.isSafeInteger(data.seq) || data.seq<0 || !['snapshot','delta'].includes(type)) throw Error('invalid book metadata');
      if(type==='delta' && !state) throw Error('snapshot required');
      if(type==='delta' && data.u===state.u && data.seq===state.seq) return null;
      if(type==='delta' && (data.u<=state.u || data.seq<state.seq)) throw Error('out of order book');
      const sides=['b','a'].map(key=>{
        if(!Array.isArray(data[key])) throw Error('invalid book side');
        const levels=new Map(type==='snapshot'?[]:state[key]);
        const seen=new Set();
        for(const row of data[key]){
          if(!Array.isArray(row)||row.length!==2||row.some(x=>typeof x!=='string'||!/^\d+(\.\d+)?$/.test(x))) throw Error('invalid level');
          const [p,q]=row.map(Number);
          if(!Number.isFinite(p)||p<=0||!Number.isFinite(q)||q<0||seen.has(p)) throw Error('invalid level');
          seen.add(p);
          if(q===0){if(type==='snapshot')throw Error('zero snapshot level');levels.delete(p);}
          else levels.set(p,row.slice());
        }
        return new Map([...levels].sort((a,b)=>key==='b'?b[0]-a[0]:a[0]-b[0]).slice(0,depth));
      });
      const [b,a]=sides;
      if(!b.size||!a.size||b.keys().next().value>=a.keys().next().value)throw Error('empty or crossed book');
      state={b,a,u:data.u,seq:data.seq};
      return {s:symbol,u:data.u,seq:data.seq,b:[...b.values()].map(x=>x.slice()),a:[...a.values()].map(x=>x.slice())};
    } catch(error){state=null;throw error;}
  }
  return {apply,reset(){state=null;}};
}
