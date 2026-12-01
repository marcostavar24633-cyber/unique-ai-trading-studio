import {createPortfolioPaper} from './portfolio-paper.mjs';
import {createEquityHistory} from './equity-history.mjs';
import {defaults} from './paper.mjs';

// One checkpoint contains both components. History measures closing equity only;
// the engine's risk limits additionally observe opening equity.
export function createPortfolioSession(config={}, {maxPoints=10000,checkpoint}={}){
  const historyOptions={initialBalance:config.balance??defaults.balance,maxPoints};
  if(checkpoint!==undefined&&(!checkpoint||checkpoint.version!==1||!checkpoint.portfolio||!checkpoint.history))throw new RangeError('Invalid portfolio session checkpoint');
  const engine=createPortfolioPaper(config,checkpoint?.portfolio);
  const history=createEquityHistory(historyOptions,checkpoint?.history);
  const state=engine.snapshot(),last=history.series().at(-1);
  if(state.lastTime===-1?last!==undefined:(!last||last.time!==state.lastTime||last.equity!==state.equity||last.cash!==state.cash))
    throw new RangeError('Portfolio and equity history checkpoints disagree');
  let failed=false;
  function healthy(){if(failed)throw new Error('Portfolio session requires recovery');}
  function step(batch){
    healthy();
    // If either component fails, do not expose a partially committed checkpoint.
    try{
      const decisions=engine.step(batch);
      history.record(engine.snapshot());
      return decisions;
    }catch(error){failed=true;throw error;}
  }
  return {
    step,
    snapshot(){healthy();return {portfolio:engine.snapshot(),history:history.summary(),series:history.series()};},
    save(){healthy();return {version:1,portfolio:engine.save(),history:history.save()};},
    setKillSwitch(enabled){healthy();engine.setKillSwitch(enabled);}
  };
}
