import {openPortfolioSessionStore} from './portfolio-store.mjs';
import {createPortfolioSession} from './portfolio-session.mjs';

// Explicit paper-only runner. No network or real order execution.
export async function openPortfolioRunner(path,config={}, {maxPoints=10000}={}){
  config=structuredClone(config);
  const store=await openPortfolioSessionStore(path,config,{maxPoints});
  let session;
  try{
    const checkpoint=await store.load();
    session=createPortfolioSession(config,{maxPoints,checkpoint:checkpoint??undefined});
    if(checkpoint===null)await store.save(session.save());
  }catch(error){await store.close();throw error;}
  let busy=false,failed=false,closed=false;
  function healthy(){
    if(closed||failed||busy)throw new Error('Portfolio runner closed, busy or requires recovery');
  }
  async function commit(operation){
    healthy();busy=true;
    try{
      const result=operation();
      await store.save(session.save());
      return result;
    }catch(error){failed=true;throw error;}
    finally{busy=false;}
  }
  return {
    step:batch=>commit(()=>session.step(batch)),
    setKillSwitch:enabled=>commit(()=>session.setKillSwitch(enabled)),
    snapshot(){healthy();return session.snapshot();},
    async close(){
      if(busy)throw new Error('Portfolio runner busy');
      if(!closed){await store.close();closed=true;}
    }
  };
}
