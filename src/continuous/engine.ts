import {existsSync,mkdirSync,writeFileSync,renameSync,appendFileSync,readFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {AgentWorkflowRunner,OmegaRuntime,type AgentWorkflow} from '@future-agi/omega-core'

export type Job={id:string,repo:string,kind:string,payload:any}
export type Handler=(job:Job,previous:Record<string,any>,workdir:string)=>Promise<any>

const readJson=(p:string)=>JSON.parse(readFileSync(p,'utf8'))
const writeJson=(p:string,v:unknown)=>writeFileSync(p,JSON.stringify(v))
const writeJsonAtomic=(p:string,v:unknown)=>{writeJson(p+'.tmp',v);renameSync(p+'.tmp',p)}

function appendEvent(eventsPath:string,entry:Record<string,unknown>){
 appendFileSync(eventsPath,JSON.stringify({...entry,timestamp:new Date().toISOString()})+'\n')
}

function acquireLock(lockPath:string){
 if(existsSync(lockPath)){
  const pid=Number(readFileSync(lockPath,'utf8'))
  try{process.kill(pid,0);throw Error('Another shift process is already active (pid '+pid+')')}
  catch(e:any){if(e.code!=='ESRCH')throw e}
  unlinkSync(lockPath)
 }
 writeFileSync(lockPath,String(process.pid),{flag:'wx'})
}

function releaseLock(lockPath:string){
 try{unlinkSync(lockPath)}catch{}
}

function stageFile(jobDir:string,stage:string){return join(jobDir,'stage-'+stage+'.json')}
function checkpointFile(jobDir:string){return join(jobDir,'omega.json')}
function statusFile(root:string){return join(root,'status.json')}
function eventsFile(root:string){return join(root,'events.jsonl')}

function buildLinearWorkflow(jobId:string,stageNames:string[]):AgentWorkflow{
 const nodes=[
  {id:'start',kind:'input' as const},
  ...stageNames.map(s=>({id:s,kind:'tool' as const,config:{tool:s}})),
  {id:'end',kind:'output' as const}
 ]
 const sequence=['start',...stageNames,'end']
 const edges=sequence.slice(1).map((target,i)=>({source:sequence[i],target,id:'edge'+i}))
 return {id:'antibody-continuous-'+jobId,name:'Continuous job '+jobId,entryNodeIds:['start'],outputNodeId:'end',nodes,edges}
}

async function runJob(
 job:Job,
 jobDir:string,
 handlers:Record<string,Handler>,
 stageNames:string[],
 eventsPath:string,
 stopAfter:string|undefined
):Promise<{success:boolean,error?:string}>{
 mkdirSync(jobDir,{recursive:true})

 appendEvent(eventsPath,{event:'job_start',job_id:job.id})

 const runtime=new OmegaRuntime()
 let failure:unknown
 let previous:Record<string,any>={}

 // Rebuild previous from already-completed stages on resume
 for(const name of stageNames){
  const sf=stageFile(jobDir,name)
  if(existsSync(sf)){
   previous[name]=readJson(sf)
  }else{
   break
  }
 }

 for(const name of stageNames){
  runtime.tools.register({
   name,
   description:name,
   inputSchema:{type:'object',properties:{}},
   execute:async()=>{
    const sf=stageFile(jobDir,name)
    if(existsSync(sf)){
     previous[name]=readJson(sf)
     return {artifact:name}
    }
    const t0=Date.now()
    appendEvent(eventsPath,{event:'stage_start',job_id:job.id,stage:name})
    try{
     const result=await handlers[name](job,{...previous},jobDir)
     writeJsonAtomic(sf,result)
     previous[name]=result
     const duration=Date.now()-t0
     appendEvent(eventsPath,{event:'stage_end',job_id:job.id,stage:name,duration_ms:duration})
     return {artifact:name}
    }catch(e:unknown){
     failure=e
     appendEvent(eventsPath,{event:'stage_error',job_id:job.id,stage:name})
     throw e
    }
   }
  })
 }

 const cpFile=checkpointFile(jobDir)
 const runner=new AgentWorkflowRunner({
  runtime,
  durability:'sync',
  onCheckpoint:async(cp:unknown)=>{
   if(failure)return
   writeJsonAtomic(cpFile,cp)
   if(stopAfter&&stageNames.includes(stopAfter)&&existsSync(stageFile(jobDir,stopAfter)))process.exit(75)
  }
 })

 const workflow=buildLinearWorkflow(job.id,stageNames)
 const input={input:{id:job.id}}
 try{
  if(existsSync(cpFile)){
   await runner.resume(workflow,input,{checkpoint:readJson(cpFile)})
  }else{
   await runner.run(workflow,input)
  }
  if(failure)throw failure
 }catch(e:unknown){
  const msg=e instanceof Error?e.message:String(e)
  appendEvent(eventsPath,{event:'job_error',job_id:job.id,error:msg})
  return {success:false,error:msg}
 }

 appendEvent(eventsPath,{event:'job_end',job_id:job.id})
 return {success:true}
}

export async function shift(
 root:string,
 jobs:Job[],
 handlers:Record<string,Handler>,
 durationMs:number,
 parallel=2
):Promise<void>{
 mkdirSync(root,{recursive:true})
 const lockPath=join(root,'shift.pid')
 acquireLock(lockPath)

 const eventsPath=eventsFile(root)
 const stageNames=Object.keys(handlers)
 const stopAfter=process.env.ANTIBODY_STOP_AFTER

 const started=Date.now()
 const deadline=started+durationMs
 appendEvent(eventsPath,{event:'shift_start',jobs:jobs.length,parallel})
 let lastHeartbeat=Date.now()
 let interrupted=false

 // Heartbeat and gap detection via periodic checks around awaits
 // We track activity time; actual gap detection happens before each job dispatch

 const succeeded:string[]=[]
 const failed:Record<string,string>={}

 // Persist status atomically
 const flushStatus=()=>{
  writeJsonAtomic(statusFile(root),{succeeded,failed:Object.keys(failed),errors:failed})
 }

 // Build queue: skip jobs with all stages already complete
 const pending:Job[]=[]
 for(const job of jobs){
  const jobDir=join(root,'jobs',job.id)
  const allDone=stageNames.every(s=>existsSync(stageFile(jobDir,s)))
  if(allDone){
   succeeded.push(job.id)
  }else{
   pending.push(job)
  }
 }
 flushStatus()

 let idx=0
 const active=new Set<Promise<void>>()

 const heartbeat=()=>{
  const now=Date.now()
  if(now-lastHeartbeat>=30000){
   appendEvent(eventsPath,{event:'heartbeat'})
   lastHeartbeat=now
  }
 }

 const checkGap=()=>{
  const gap=Date.now()-lastHeartbeat
  if(!interrupted&&gap>100000){
   interrupted=true
   appendEvent(eventsPath,{event:'gap_abort',gap_ms:gap})
  }
  return interrupted
 }
 const pulse=setInterval(()=>{checkGap();heartbeat()},30000)
 const dispatch=async(job:Job)=>{
  if(checkGap())return
  checkGap()
  const jobDir=join(root,'jobs',job.id)
  const result=await runJob(job,jobDir,handlers,stageNames,eventsPath,stopAfter)
  checkGap()
  heartbeat()
  if(result.success){
   succeeded.push(job.id)
  }else{
   failed[job.id]=result.error??'unknown'
  }
  flushStatus()
 }

 // Fill up to parallel slots without sleeping
 const fill=()=>{
  while(active.size<parallel&&idx<pending.length&&Date.now()<deadline){
   if(checkGap())break
   heartbeat()
   const job=pending[idx++]
   const p=dispatch(job).then(()=>{active.delete(p)})
   active.add(p)
  }
 }

 // Keep filling as slots free
 const drainLoop=async()=>{
  fill()
  while(active.size>0&&Date.now()<deadline){
   await Promise.race([...active])
   fill()
  }
 }

 try{
  await drainLoop()
 }finally{
  if(active.size>0){
   // Wait for in-flight jobs to finish gracefully even if deadline passed
   await Promise.allSettled([...active])
  }
  appendEvent(eventsPath,{event:'shift_end',elapsed:Date.now()-started,interrupted})
  clearInterval(pulse)
  releaseLock(lockPath)
  flushStatus()
 }
}
