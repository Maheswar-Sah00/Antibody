import {existsSync,mkdirSync,writeFileSync,renameSync,appendFileSync,unlinkSync} from 'node:fs'
import {related} from './indexer.ts'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {AgentWorkflowRunner,OmegaRuntime,type AgentWorkflow} from '@future-agi/omega-core'
import {ask,collect,group,candidate,git,hash,json,pathCheck,probe,read,revision,snapshot,verifyPatch} from './tools.ts'
import {scan} from './sonar.ts'
import {verdict} from './verdict.ts'
import {render} from './report.ts'
if(existsSync('.env'))process.loadEnvFile('.env')
const [cmd,...args]=process.argv.slice(2)
const load=(file:string)=>JSON.parse(read(file))
function config(){
 const [folder,fix,target='HEAD',file='index.js',test='test.js']=args
 if(!folder||!fix)throw Error('run <repo> <fix> [target] [source] [test]')
 const repo=resolve(folder)
 const fixed=revision(repo,fix)
 if(group(file).some(x=>group(test,true).some(t=>t.toLowerCase()===x.toLowerCase())))throw Error('Test overlaps source')
 return {repo,fixed,parent:revision(repo,fixed+'^'),target:revision(repo,target),file,test}
}
if(cmd==='discover'){
 const repo=resolve(args[0])
 const commits=git(repo,'log','-80','--no-merges','--format=%H%x09%s','--','index.js','test.js').trim().split('\n')
 for(const line of commits){
  const rev=line.split('\t')[0]
  if(!rev)continue
  const files=git(repo,'diff-tree','--no-commit-id','--name-only','-r',rev).split('\n')
  if(files.includes('index.js')&&files.includes('test.js'))console.log(line)
 }
 process.exit(0)
}
if(!['run','resume'].includes(cmd))throw Error('Expected discover, run or resume')
const resume=cmd==='resume'
const id=resume?args[0]:randomUUID()
if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid run ID')
const dir=resolve('runs',id)
const path=(name:string)=>join(dir,name)
if(!resume)mkdirSync(dir,{recursive:true})
const cfg:ReturnType<typeof config>=resume?load(path('config.json')):config()
if(!resume)json(path('config.json'),cfg)
console.log('Live run',id)
const {repo,fixed,parent,target,file,test}=cfg
const witness=snapshot(repo,fixed,test)
const original=snapshot(repo,target,file)
const contract=git(repo,'log','-1','--format=%B',fixed).slice(0,1500)
const delta=git(repo,'diff','--no-ext-diff','--no-textconv',parent,fixed,'--',...group(test,true)).slice(0,4700)
const key='antibody-'+id.slice(0,12)
const fetchResult=(name:string)=>load(path(name+'.json'))
const runProbe=(name:string,code:string)=>probe(path(name),file,code,test,witness)
const same=(a:any,b:any)=>a.pass===b.pass&&a.count===b.count&&JSON.stringify(a.failures)===JSON.stringify(b.failures)
function history(){
 const a=runProbe('parent',snapshot(repo,parent,file))
 const b=runProbe('fixed',snapshot(repo,fixed,file))
 if(a.pass||!b.pass||a.count!==b.count)throw Error('No valid fail-to-pass historical witness')
 return {before:a,after:b,contract}
}
function investigate(){
 const checks=runProbe('target',original)
 const again=runProbe('repeat',original)
 const reference=fetchResult('history').before
 const stable=same(checks,again)&&checks.signature===again.signature
 const reproduced=stable&&!checks.pass&&!!checks.signature&&checks.signature===reference.signature&&same(checks,reference)
 const current=revision(repo,'HEAD')
 const head=current===target?checks:runProbe('head',snapshot(repo,current,file))
 const native=probe(path('native-head'),file,snapshot(repo,current,file),test,snapshot(repo,current,test))
 return {checks,stable,reproduced,current,head,native,related:related(repo,fixed,target,group(file)[0])}
}
function propose(n:number){
 if(process.env.ANTIBODY_CHECK_ONLY==='1')return {skipped:true}
 const prior=n===2?fetchResult('evaluate1'):null
 if(!fetchResult('investigate').reproduced||prior?.accepted)return {skipped:true}
 const attempt=path('attempt'+n)
 mkdirSync(attempt,{recursive:true})
 const previous=n===2&&existsSync(path('attempt1/source.txt'))?read(path('attempt1/source.txt')):original
 const src=join(attempt,'source.txt')
 const receipt=join(attempt,'tirion.json')
 if(!existsSync(src)){
  if(existsSync(receipt)){
   if(load(receipt).status!==0)return {failed:true,receipt:load(receipt)}
   throw Error('Interrupted model call. Inspect receipt before rerunning.')
  }
  const failure=read(path('target/result.tap')).split('not ok').slice(1,3).map(x=>x.slice(0,560))
  let body
  try{body=ask(file,previous,JSON.stringify({contract,delta,failure,feedback:prior?.feedback}),receipt)}
  catch(e){if(existsSync(receipt)&&load(receipt).status!==0)return {failed:true,receipt:load(receipt)};throw e}
  writeFileSync(src,body)
 }
 const body=read(src)
 const project=join(attempt,'project')
 const sha=existsSync(join(attempt,'repair.patch'))?revision(project,'HEAD'):candidate(project,file,original,body)
 if(snapshot(project,sha,file)!==body)throw Error('Candidate mismatch')
 return {sha,source:hash(body),receipt:load(receipt)}
}
async function evaluate(n:number){
 const prop=fetchResult('propose'+n)
 if(prop.skipped)return {skipped:true}
 if(prop.failed)return {accepted:false,feedback:'Prior generation failed. Use a single minimal edit.'}
 const attempt=path('attempt'+n)
 const project=join(attempt,'project')
 const body=collect(project,file)
 if(hash(body)!==prop.source||revision(project,'HEAD')!==prop.sha)throw Error('Candidate was changed')
 const run=probe(join(attempt,'validation'),file,body,test,witness)
 const frozen=run.witness===fetchResult('history').after.witness&&run.count===fetchResult('history').after.count
 if(!run.pass||!frozen)return {run,accepted:false,feedback:read(join(attempt,'validation/result.tap')).split('not ok')[1]?.slice(0,900)??'Restore the test contract'}
 if(snapshot(project,prop.sha,file)!==body||git(project,'diff','--name-only','HEAD').trim())throw Error('Candidate no longer matches tested revision')
 const sonar=await scan(project,key,prop.sha)
 const blockers=sonar.issues.filter((i:any)=>['BLOCKER','CRITICAL'].includes(i.severity))
 const accepted=sonar.gate==='OK'&&!blockers.length&&sonar.total===sonar.issues.length
 return {run,sonar,accepted,feedback:accepted?null:{conditions:sonar.conditions,blockers}}
}
function review(){
 const h=fetchResult('history'),i=fetchResult('investigate')
 const attempts=[1,2].map(n=>({n,proposal:fetchResult('propose'+n),evaluation:fetchResult('evaluate'+n)})).filter(a=>!a.proposal.skipped)
 const best=attempts.at(-1)
 const v=best?.evaluation
 const state=process.env.ANTIBODY_CHECK_ONLY==='1'&&i.reproduced?'REPRODUCED':verdict({parentFailed:!h.before.pass,fixedPassed:h.after.pass&&i.stable&&(i.checks.pass||i.reproduced),targetFailed:i.reproduced,candidatePassed:v?.run?.pass===true,testsFrozen:v?.run?.witness===h.after.witness,gate:v?.accepted?v.sonar.gate:'BLOCKED',sha:best?.proposal.sha,analyzed:v?.sonar?.analyzed})
 const report={id,config:cfg,state,history:h,investigation:i,attempts}
 if(state==='REVIEW_READY'&&best){
  const attempt=path('attempt'+best.n)
  verifyPatch(file,original,join(attempt,'repair.patch'),best.proposal.source)
  if(hash(collect(join(attempt,'project'),file))!==best.proposal.source)throw Error('Review artifact changed')
 }
 json(path('report.json'),report)
 writeFileSync(path('report.html'),render(report))
 console.log(state,path('report.html'))
 return {state}
}
const stages:Record<string,()=>unknown>={history,investigate,propose1:()=>propose(1),evaluate1:()=>evaluate(1),propose2:()=>propose(2),evaluate2:()=>evaluate(2),review}
const ids=Object.keys(stages)
const workflow:AgentWorkflow={id:'antibody-live-v1',name:'Historical repair',entryNodeIds:['start'],outputNodeId:'end',
 nodes:[{id:'start',kind:'input'},...ids.map(id=>({kind:'tool' as const,id,config:{tool:id}})),{id:'end',kind:'output'}],
 edges:[...ids,'end'].map((target,j)=>({source:['start',...ids][j],target,id:'edge'+j}))}
const runtime=new OmegaRuntime()
const record=(stage:string,event:string)=>appendFileSync(path('events.jsonl'),JSON.stringify({stage,event,at:new Date(),pid:process.pid})+'\n')
let failure:unknown
for(const name of ids)runtime.tools.register({name,description:name,inputSchema:{type:'object',properties:{}},execute:async()=>{
 if(existsSync(path(name+'.json')))return {artifact:name}
 console.log('Starting',name)
 record(name,'started')
 try{
  const value=await stages[name]()
  json(path(name+'.tmp'),value)
  renameSync(path(name+'.tmp'),path(name+'.json'))
  record(name,'finished')
  return {artifact:name}
 }catch(e){failure=e;record(name,'error');throw e}
}})
const checkpoint=path('omega.json')
const runner=new AgentWorkflowRunner({runtime,durability:'sync',onCheckpoint:async cp=>{
 if(failure)return
 json(checkpoint+'.tmp',cp)
 renameSync(checkpoint+'.tmp',checkpoint)
 if(process.env.ANTIBODY_STOP_AFTER && ids.includes(process.env.ANTIBODY_STOP_AFTER)&&existsSync(path(process.env.ANTIBODY_STOP_AFTER+'.json')))process.exit(75)
}})
const lock=path('running.pid')
if(existsSync(lock)){
 const pid=Number(read(lock))
 try{process.kill(pid,0);throw Error('Run already active')}catch(e:any){if(e.code!=='ESRCH')throw e}
 unlinkSync(lock)
}
writeFileSync(lock,String(process.pid),{flag:'wx'})
try{
 const input={input:{id}}
 if(resume&&existsSync(checkpoint))await runner.resume(workflow,input,{checkpoint:load(checkpoint)})
 else await runner.run(workflow,input)
 if(failure)throw failure
 if(!existsSync(path('review.json')))throw Error('Workflow incomplete')
}finally{unlinkSync(lock)}
