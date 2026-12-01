// Record actual simulator observations, not reconstructed prices or fabricated history.
export function createEquityHistory({initialBalance=10000,maxPoints=10000}={},checkpoint){
  if(!Number.isFinite(initialBalance)||initialBalance<=0||!Number.isSafeInteger(maxPoints)||maxPoints<2||maxPoints>100000)throw new RangeError('Invalid equity history configuration');
  const points=[];
  let peak=initialBalance,maxDrawdown=0,count=0;
  if(checkpoint!==undefined){
    const s=structuredClone(checkpoint);
    const fail=()=>{throw new RangeError('Invalid equity history checkpoint');};
    if(!s||s.version!==1||s.initialBalance!==initialBalance||s.maxPoints!==maxPoints||
      !Number.isSafeInteger(s.count)||s.count<0||!Array.isArray(s.points)||s.points.length!==Math.min(s.count,maxPoints)||
      !Number.isFinite(s.peak)||s.peak<initialBalance||!Number.isFinite(s.maxDrawdown)||s.maxDrawdown<0||s.maxDrawdown>1)fail();
    if(s.count===0&&(s.peak!==initialBalance||s.maxDrawdown!==0))fail();
    let priorTime=-1,runningPeak=initialBalance,observedDrawdown=0;
    for(const p of s.points){
      if(!p||!Number.isSafeInteger(p.time)||p.time<=priorTime||![p.cash,p.equity].every(v=>Number.isFinite(v)&&v>=0)||
        p.cash>p.equity||p.equity>s.peak||!Number.isFinite(p.drawdown)||p.drawdown<0||p.drawdown>s.maxDrawdown||
        p.returnFraction!==(p.equity-initialBalance)/initialBalance)fail();
      priorTime=p.time;
      runningPeak=Math.max(runningPeak,p.equity);
      if(s.count<=maxPoints&&p.drawdown!==(runningPeak-p.equity)/runningPeak)fail();
      if(p.drawdown<(runningPeak-p.equity)/runningPeak-1e-12||p.drawdown>(s.peak-p.equity)/s.peak+1e-12)fail();
      observedDrawdown=Math.max(observedDrawdown,p.drawdown);
    }
    if(s.count<=maxPoints&&(s.peak!==runningPeak||s.maxDrawdown!==observedDrawdown))fail();
    if(s.points.length&&Math.abs(s.points.at(-1).drawdown-(s.peak-s.points.at(-1).equity)/s.peak)>1e-12)fail();
    peak=s.peak;maxDrawdown=s.maxDrawdown;count=s.count;
    for(const p of s.points)points.push(p);
  }
  function record(snapshot){
    const {lastTime:time,equity,cash}=snapshot??{};
    if(!Number.isSafeInteger(time)||time<0||![equity,cash].every(v=>Number.isFinite(v)&&v>=0)||cash>equity)throw new RangeError('Invalid equity observation');
    const previous=points.at(-1);
    if(previous&&time<=previous.time)throw new RangeError('Duplicate or regressive equity observation');
    peak=Math.max(peak,equity);
    const drawdown=(peak-equity)/peak;
    maxDrawdown=Math.max(maxDrawdown,drawdown);
    points.push({time,equity,cash,drawdown,returnFraction:(equity-initialBalance)/initialBalance});
    count++;
    if(points.length>maxPoints)points.shift();
  }
  function summary(){
    const last=points.at(-1);
    return {initialBalance,observations:count,retained:points.length,truncated:count>points.length,
      equity:last?.equity??initialBalance,netProfit:(last?.equity??initialBalance)-initialBalance,
      returnFraction:last?.returnFraction??0,peak,maxDrawdown,currentDrawdown:last?.drawdown??0,
      firstTime:points[0]?.time??null,lastTime:last?.time??null};
  }
  return {record,summary,series:()=>structuredClone(points),save:()=>structuredClone({version:1,initialBalance,maxPoints,peak,maxDrawdown,count,points})};
}
