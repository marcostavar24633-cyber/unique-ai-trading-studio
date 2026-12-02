import {constants} from 'node:fs';
import {open,mkdir,realpath,mkdtemp,rename,rm} from 'node:fs/promises';
import {dirname,basename,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createPortfolioPaper} from './portfolio-paper.mjs';
import {createPortfolioSession} from './portfolio-session.mjs';

// Linux-only storage. All cooperating writers must hold this kernel lock.
export async function openPortfolioStore(path,config={}){
  return openStore(path,raw=>createPortfolioPaper(config,raw).save(),state=>state);
}
export async function openPortfolioSessionStore(path,config={}, {maxPoints=10000}={}){
  return openStore(path,checkpoint=>createPortfolioSession(config,{maxPoints,checkpoint}).save(),state=>state.portfolio);
}
async function openStore(path,normalize,portfolio){
  if(process.platform!=='linux'||typeof path!=='string'||!path.trim())throw new RangeError('Linux portfolio state path required');
  const requested=resolve(path);
  await mkdir(dirname(requested),{recursive:true,mode:0o700});
  const parent=await realpath(dirname(requested)),target=join(parent,basename(requested));
  const lock=await open(target+'.lock',constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
  let closed=false,busy=false;
  try{
    if(!(await lock.stat()).isFile())throw new Error('Invalid portfolio lock file');
    const result=spawnSync('flock',['-n','-E','75','3'],{stdio:['ignore','ignore','pipe',lock.fd]});
    if(result.error)throw result.error;
    if(result.status!==0)throw new Error(result.status===75?'Portfolio already locked':'Portfolio lock failed');
  }catch(error){await lock.close();throw error;}
  async function exclusive(operation){
    if(closed||busy)throw new Error('Portfolio store closed or busy');
    busy=true;
    try{return await operation();}finally{busy=false;}
  }
  async function read(){
    let file;
    try{
      file=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const stat=await file.stat();
      if(!stat.isFile()||stat.size>32*1024*1024)throw new Error('Invalid portfolio state file');
      const raw=JSON.parse(await file.readFile('utf8'));
      return normalize(raw);
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
    finally{await file?.close();}
  }
  async function syncDirectory(){
    const directory=await open(parent,'r');
    try{await directory.sync();}finally{await directory.close();}
  }
  return {
    load:()=>exclusive(read),
    save:checkpoint=>exclusive(async()=>{
      const state=normalize(checkpoint);
      const previous=await read();
      if(previous&&portfolio(state).lastTime<portfolio(previous).lastTime)throw new RangeError('Portfolio checkpoint regression');
      if(previous&&portfolio(state).lastTime===portfolio(previous).lastTime){
        const old=structuredClone(previous);
        portfolio(old).killSwitch=portfolio(state).killSwitch;
        if(JSON.stringify(old)!==JSON.stringify(state))throw new RangeError('Conflicting portfolio checkpoint');
        if(portfolio(previous).killSwitch===portfolio(state).killSwitch){
          // A previous attempt may have renamed the file before failing to sync its directory.
          await syncDirectory();
          return;
        }
      }
      const payload=JSON.stringify(state)+'\n';
      if(Buffer.byteLength(payload)>32*1024*1024)throw new RangeError('Portfolio checkpoint too large');
      const temp=await mkdtemp(join(parent,'.portfolio-'));
      try{
        const file=await open(join(temp,'state.json'),'wx',0o600);
        try{await file.writeFile(payload);await file.sync();}finally{await file.close();}
        await rename(join(temp,'state.json'),target);
        await syncDirectory();
      }finally{await rm(temp,{recursive:true,force:true});}
    }),
    async close(){
      if(busy)throw new Error('Portfolio store busy');
      if(!closed){closed=true;await lock.close();}
    }
  };
}
