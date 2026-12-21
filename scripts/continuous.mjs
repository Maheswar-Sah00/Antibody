import {readFileSync,writeFileSync,mkdirSync,existsSync,appendFileSync,renameSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {shift} from '../src/continuous/engine.ts'
import {runTrial} from '../src/continuous/probe.ts'
import {applyMutation} from '../src/continuous/mutations.ts'
import {remember,prioritize} from '../src/continuous/memory.ts'
import {hash,git,read,json,cleanEnv} from '../src/live/tools.ts'
const run=promisify(execFile)
const root=resolve('runs/continuous')
const segment=Number(process.env.AB_SEGMENT||0)
if(![0,1,2].includes(segment))throw Error('Bad segment')
const smoke=process.argv.includes('--smoke')
const dir=join(root,smoke?'preflight':'active')
mkdirSync(dir,{recursive:true})
const load=p=>JSON.parse(read(p))
const jobsFile=join(dir,'queue.json')
const atomic=(file,data)=>{json(file+'.tmp',data);renameSync(file+'.tmp',file)}
const trial=async(t,change,extra)=>{
 const r=await runTrial(t,change,extra)
 if(r.status==='invalid'&&/docker:|daemon|pipe\/docker|dockerDesktop|connection refused/i.test(r.detail))throw Error('Docker unavailable')
 return {...r,detail:r.status==='invalid'?r.detail.slice(-300):undefined}
}
function build(){
 const list=prioritize(load(join(root,'plan.json')),join(dir,'memory/memory.jsonl'))
 const buckets=new Map()
 for(const row of list){
  if(!buckets.has(row.repo))buckets.set(row.repo,[])
  buckets.get(row.repo).push(row)
 }
 const jobs=[]
 const add=(kind,repo,payload)=>jobs.push({kind,repo,id:hash(JSON.stringify([kind,repo,payload])).slice(0,20),payload})
 if(!smoke)for(const fix of ['c501a70','c77bbd0'])add('repair','pretty-ms',{fix})
 const historical=[]
 for(const repo of buckets.keys()){
  if(['ramda','date-fns'].includes(repo))continue
  const cwd='runs/targets/'+repo
  const log=git(cwd,'log','--format=@@%H','--name-only','--no-merges','HEAD','--','index.js','test.js')
  for(const chunk of log.split('@@').slice(0,-1)){
   const [fix,...files]=chunk.trim().split('\n')
   if(files.includes('index.js')&&files.includes('test.js'))historical.push({repo,fix})
  }
 }
 const pick=['camelcase','ramda','date-fns','parse-ms','pretty-ms','pretty-bytes','array-move']
 const ordered=[...new Set([...pick,...buckets.keys()])].filter(k=>buckets.has(k))
 for(let n=0;n<Math.max(...Array.from(buckets.values(),v=>v.length));n++){
  for(const repo of ordered){
   const row=buckets.get(repo)[n]; if(!row)continue
   add('mutation',repo,{...row,zone:row.runner==='dates'?'America/New_York':'UTC'})
  }
  for(let k=0;k<3&&historical.length;k++){
   const h=historical.shift()
   add('history',h.repo,{fix:h.fix})
  }
 }
 // Compare date arithmetic on DST, UTC, fractional-offset and southern hemisphere clocks
 for(const zone of ['UTC','Asia/Kathmandu','Australia/Lord_Howe',...(segment?['Europe/London','Pacific/Apia','America/St_Johns','Australia/Eucla','Pacific/Chatham','Africa/Casablanca','Asia/Kolkata','Asia/Tokyo','Pacific/Kiritimati','America/Sao_Paulo','America/Phoenix','Antarctica/Troll']:[])])for(const row of buckets.get('date-fns')??[]){
  if(/Date|Day|Month|Week|Time|Hour|Minute|Offset|Year|Interval|startOf|endOf|format|parse|difference/i.test(row.file))add('mutation',row.repo,{...row,zone})
 }
 if(smoke)return jobs.slice(0,4)
 if(new Set(jobs.map(j=>j.id)).size!==jobs.length)throw Error('Duplicate work')
 return segment?jobs.filter((j,i)=>i%2===segment-1):jobs
}
const jobs=existsSync(jobsFile)?load(jobsFile):build()
if(!existsSync(jobsFile))atomic(jobsFile,jobs)
const cache=new Map()
async function baseline(t){
 const key=hash([t.sha,t.test,t.zone].join('!'))
 const file=join(dir,'baseline-'+key+'.json')
 if(existsSync(file))return load(file)
 if(!cache.has(key))cache.set(key,trial(t).then(r=>{if(r.status==='pass')atomic(file,r);return r}))
 return cache.get(key)
}
const source=t=>read(join(root,t.repo,t.file))
const mutant=t=>applyMutation(source(t),t.mutant)
const skipped={skipped:true}
async function historical(job,work){
 const t=job.payload
 const env=cleanEnv()
 if(segment||job.kind==='history')env.ANTIBODY_CHECK_ONLY='1'
 const lock=join(work,'started')
 if(existsSync(lock))return {status:'INTERRUPTED_REVIEW'}
 writeFileSync(lock,'1',{flag:'wx'})
 let stdout=''
 try{
  const r=await run(process.execPath,['src/live/main.ts','run','runs/targets/'+job.repo,t.fix,job.kind==='repair'?t.fix+'^':'HEAD'],{env,windowsHide:true,timeout:1000000})
  stdout=r.stdout
 }catch(e){stdout=e.stdout||''}
 const id=stdout.match(/Live run ([a-f0-9-]{36})/)?.[1]
 const p=id&&join('runs',id,'report.json')
 if(!p||!existsSync(p))return {id,status:'UNSUPPORTED_OR_UNPROVEN'}
 const r=load(p)
 const a=r.attempts.at(-1)
 return {id,status:r.state,signatureVerified:!!r.investigation?.checks?.signature&&r.investigation.checks.signature===r.history.before.signature,fix:r.config.fixed,tests:r.history.after.count,sha:a?.proposal.sha,gate:a?.evaluation.sonar?.gate,analyzed:a?.evaluation.sonar?.analyzed,leads:r.investigation.related.ranked.length}
}
const handlers={
 historian:async(job,_,work)=>job.kind==='mutation'?baseline(job.payload):historical(job,work),
 investigator:async({payload:t,kind},p)=>kind==='mutation'&&p.historian.status==='pass'?trial(t,mutant(t)):skipped,
 skeptic:async({payload:t,kind},p)=>{
  if(kind!=='mutation')return {status:p.historian.status}
  const a=p.investigator
  if(a.skipped)return {status:'NO_BASELINE'}
  if(!['pass','assertion'].includes(a.status)||a.count!==p.historian.count)return {status:'INCONCLUSIVE'}
  if(a.status==='assertion'&&a.failures.length)return {status:'KILLED'}
  if(a.status!=='pass')return {status:'INCONCLUSIVE'}
  const b=await trial(t,mutant(t))
  return {status:b.status==='pass'&&b.count===a.count?'SURVIVED':'UNSTABLE',repeat:b}
 },
 testEngineer:async(job,p,work)=>{
  if(segment||smoke||p.skeptic.status!=='SURVIVED')return skipped
  const t=job.payload
  if(t.zone!=='UTC'||t.runner!=='esm'||t.file!=='index.js')return skipped
  const slots=join(dir,'requests');mkdirSync(slots,{recursive:true})
  const marker=join(slots,t.repo)
  if(!existsSync(marker)){
   if(readdirSync(slots).length>=6)return {budget:true}
   writeFileSync(marker,job.id,{flag:'wx'})
  }else if(read(marker)!==job.id)return skipped
  const proposal=join(work,'proposal.json')
  if(!existsSync(proposal))atomic(proposal,t)
  try{
   await run(process.execPath,['scripts/extra-test.mjs',proposal],{env:cleanEnv(),windowsHide:true,timeout:220000})
   return {generated:true}
  }catch{return {generated:false}}
 },
 verifier:async({payload:t},p,work)=>{
  if(!p.testEngineer.generated)return skipped
  const extra=join(work,'witness.js')
  const good=await trial(t,undefined,extra)
  if(good.status!=='pass'||good.count!==p.historian.count+1)return {validated:false,good}
  const bad=await trial(t,mutant(t),extra)
  const again=await trial(t,mutant(t),extra)
  const valid=[bad,again].every(v=>v.status==='assertion'&&v.count===good.count&&v.failures.length===1)&&bad.failures[0]===again.failures[0]
  return {validated:valid,good,bad,again}
 },
 quality:async({payload:t},p,work)=>{
  if(!p.verifier.validated)return skipped
  try{
   await run(process.execPath,['scripts/extra-test.mjs',join(work,'proposal.json'),'scan'],{env:cleanEnv(),windowsHide:true,timeout:600000})
   return load(join(work,'gate.json'))
  }catch{return {accepted:false}}
 },
 reporter:async(job,p,work)=>{
  const t=job.payload
  const status=p.quality.accepted?'TEST_PATCH_READY':p.skeptic.status
  const row={id:job.id,repo:job.repo,kind:job.kind,file:t.file,sha:t.sha,zone:t.zone,line:t.mutant?.line,mutation:t.mutant?.kind,fix:t.fix,status,signatureVerified:p.historian.signatureVerified,tests:p.historian.count??p.historian.tests,gate:p.quality.gate??p.historian.gate,generated:p.testEngineer.generated,validated:p.verifier.validated}
  if(t.mutant)await remember(dir,{...row,kind:t.mutant.kind,duration:p.investigator.duration??0})
  if(!existsSync(join(work,'record.json'))){
   atomic(join(work,'record.json'),row)
   appendFileSync(join(dir,'results.jsonl'),JSON.stringify({...row,at:new Date()})+'\n')
   console.log(new Date().toISOString(),job.id,job.repo,t.file||t.fix,status)
  }
  return row
 }
}
console.log(new Date().toISOString(),'Omega queue',jobs.length,'jobs',dir)
await shift(dir,jobs,handlers,smoke?300000:segment?14430000:8*3600000,smoke?1:2)
console.log(new Date().toISOString(),'stopped')
