// Record actual simulator observations, not reconstructed prices or fabricated history.
export function createEquityHistory({initialBalance=10000,maxPoints=10000}={}){
  if(!Number.isFinite(initialBalance)||initialBalance<=0||!Number.isSafeInteger(maxPoints)||maxPoints<2||maxPoints>100000)throw new RangeError('Invalid equity history configuration');
  const points=[];
  let peak=initialBalance,maxDrawdown=0,count=0;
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
  return {record,summary,series:()=>structuredClone(points)};
}
