import {randomBytes} from 'node:crypto';

const terminalStatuses=new Set(['Filled','Cancelled','Rejected','PartiallyFilledCanceled','Deactivated']);
const validPrice=value=>typeof value==='number'&&Number.isFinite(value)&&value>0;

function validPosition(position){
  return /^[A-Z0-9]+USDT$/.test(position?.symbol)&&[0,1,2].includes(position.positionIdx)&&
    position.id===position.symbol+':'+position.positionIdx&&['long','short'].includes(position.side)&&
    typeof position.size==='string'&&validPrice(Number(position.size))&&
    typeof position.entryPrice==='string'&&validPrice(Number(position.entryPrice))&&
    typeof position.createdTime==='string'&&/^\d+$/.test(position.createdTime)&&Number(position.createdTime)>0;
}

export function createDemoExitScenario({load,save,readPositions,submitExit,readExit,now=Date.now}){
  if(load!=null&&(!validPosition(load.position)||!validPrice(load.stop)||!validPrice(load.target)||
      (load.deadline!==null&&!Number.isSafeInteger(load.deadline))||
      (load.status==='submitted'&&(!/^demo-[a-f0-9]{28}$/.test(load.orderLinkId)||!validPrice(Number(load.submittedQty)))))){
    throw Error('Состояние сценария повреждено.');
  }
  let state=load;
  let busy=false;
  let lookup=null;
  async function record(next){
    await save(next);
    state=next;
    lookup=null;
  }
  async function exclusive(action){
    if(busy)throw Error('Идёт сверка с Bybit Demo. Повторите после её окончания.');
    busy=true;
    try{return await action();}finally{busy=false;}
  }
  function isFresh(position){
    const age=now()-position.observedAt;
    return Number.isSafeInteger(position.observedAt)&&age>=-5000&&age<=10000&&validPrice(Number(position.markPrice));
  }
  function arm({positionId,expected,stop,target,minutes}){
    return exclusive(async()=>{
      if(['watching','submitted'].includes(state?.status))throw Error('Сначала завершите текущий сценарий.');
      if(!validPrice(stop)||!validPrice(target)||!Number.isSafeInteger(minutes)||minutes<0||minutes>1440){
        throw Error('Укажите положительные уровни и лимит 0–1440 минут.');
      }
      const position=(await readPositions()).find(item=>item.id===positionId);
      if(!validPosition(position)||!isFresh(position)){
        throw Error('Нет свежей открытой позиции Demo.');
      }
      if(!expected||['side','entryPrice','createdTime','size'].some(field=>expected[field]!==position[field])){
        throw Error('Позиция изменилась. Обновите список и подтвердите её заново.');
      }
      const price=Number(position.markPrice);
      if(!(position.side==='long'?stop<price&&price<target:target<price&&price<stop)){
        throw Error('Стоп и цель должны быть по разные стороны текущего Mark Price.');
      }
      await record({status:'watching',position,stop,target,deadline:minutes?now()+minutes*60000:null});
      return state;
    });
  }
  function cancel(){
    return exclusive(async()=>{
      if(state?.status!=='watching')throw Error('Отменить можно только сценарий до отправки заявки.');
      await record({...state,status:'cancelled'});
      return state;
    });
  }
  function tick(){
    return exclusive(async()=>{
      if(state?.status==='submitted'){
        const order=await readExit({symbol:state.position.symbol,orderLinkId:state.orderLinkId});
        lookup=order?{status:order.status,filled:order.filled,source:order.source}:{status:'not-found'};
        if(order&&terminalStatuses.has(order.status)){
          const filled=Number(order.filled);
          const submitted=Number(state.submittedQty);
          if(!Number.isFinite(filled)||filled<0||filled>submitted||(order.status==='Filled'&&filled!==submitted)){
            throw Error('Объём исполнения не совпадает с заявкой Demo.');
          }
          const positions=await readPositions();
          const remaining=positions.find(item=>item.id===state.position.id&&
            item.side===state.position.side&&item.createdTime===state.position.createdTime);
          if(remaining&&!isFresh(remaining))return;
          await record({...state,status:'settled',order,remaining:remaining?.size??'0'});
        }
        return;
      }
      if(state?.status!=='watching')return;
      const current=(await readPositions()).find(item=>item.id===state.position.id);
      if(!validPosition(current)||current.side!==state.position.side||current.createdTime!==state.position.createdTime||
          current.entryPrice!==state.position.entryPrice||Number(current.size)>Number(state.position.size)){
        await record({...state,status:'position-changed'});
        return;
      }
      if(!isFresh(current))return;
      if(Number(current.size)<Number(state.position.size)){
        await record({...state,position:current});
      }
      const price=Number(current.markPrice);
      const stop=current.side==='long'?price<=state.stop:price>=state.stop;
      const target=current.side==='long'?price>=state.target:price<=state.target;
      const reason=stop?'Стоп':target?'Цель':state.deadline!==null&&now()>=state.deadline?'Лимит времени':null;
      if(!reason)return;
      const orderLinkId='demo-'+randomBytes(14).toString('hex');
      await record({...state,status:'submitted',reason,orderLinkId,submittedQty:current.size});
      // On timeout or restart the submitted state is reconciled by GET only.
      await submitExit({...current,orderLinkId});
    });
  }
  return {arm,cancel,tick,view:()=>state,readLookup:()=>lookup};
}
