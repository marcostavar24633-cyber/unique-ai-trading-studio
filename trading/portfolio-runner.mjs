import {openPortfolioSessionStore} from './portfolio-store.mjs';
import {createPortfolioSession} from './portfolio-session.mjs';

// Explicit paper-only runner. No network or real order execution.
export async function openPortfolioRunner(path,config={}, {maxPoints=10000}={}){
  config=structuredClone(config);
  const store=await openPortfolioSessionStore(path,config,{maxPoints});
  let session;
  let lastCommittedTime=-1;
  try{
    const checkpoint=await store.load();
    session=createPortfolioSession(config,{maxPoints,checkpoint:checkpoint??undefined});
    if(checkpoint===null)await store.save(session.save());
    else lastCommittedTime=checkpoint.portfolio.lastTime;
  }catch(error){await store.close();throw error;}
  let busy=false,failed=false,closed=false;
  function healthy(){
    if(closed||failed||busy)throw new Error('Portfolio runner closed, busy or requires recovery');
  }
  async function commit(operation){
    healthy();busy=true;
    try{
      const result=operation();
      const checkpoint=session.save();
      await store.save(checkpoint);
      lastCommittedTime=checkpoint.portfolio.lastTime;
      return result;
    }catch(error){failed=true;throw error;}
    finally{busy=false;}
  }
  return {
    async step(batch){
      healthy();
      if(Number.isSafeInteger(batch?.time)&&batch.time>0&&batch.time<=lastCommittedTime){
        throw new RangeError('Portfolio candle already processed');
      }
      return commit(()=>session.step(batch));
    },
    setKillSwitch:enabled=>commit(()=>session.setKillSwitch(enabled)),
    async recover(){
      if(closed||busy||!failed)throw new Error('Portfolio runner is not awaiting recovery');
      busy=true;
      try{
        const checkpoint=await store.load();
        if(checkpoint===null)throw new Error('Portfolio recovery requires a saved checkpoint');
        if(checkpoint.portfolio.lastTime<lastCommittedTime)throw new RangeError('Portfolio recovery checkpoint regression');
        const restored=createPortfolioSession(config,{maxPoints,checkpoint});
        // Confirm persistence even if the previous save failed after replacing the file.
        await store.save(checkpoint);
        session=restored;
        lastCommittedTime=checkpoint.portfolio.lastTime;
        failed=false;
      }finally{busy=false;}
    },
    snapshot(){healthy();return session.snapshot();},
    async close(){
      if(busy)throw new Error('Portfolio runner busy');
      if(!closed){await store.close();closed=true;}
    }
  };
}
