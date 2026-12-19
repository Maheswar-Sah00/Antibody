import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync,appendFileSync,unlinkSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {AgentWorkflowRunner,type AgentWorkflow} from '@future-agi/omega-core'
import {OmegaRuntime} from '@future-agi/omega-core'
import {git,hash,json,revision,snapshot,probe,group} from './tools.ts'
import {related,symbols} from './indexer.ts'
import {investigatePair} from './pair.ts'

export type Spec={repo:string,fix:string,target:string,file:string,test:string,siblings:string[],repair:boolean}
type ResolvedSpec=Spec&{fix:string,target:string,repo:string}

const loadJson=(p:string)=>JSON.parse(readFileSync(p,'utf8'))

export async function discover(c:Spec,dir:string,resume=false){
 mkdirSync(dir,{recursive:true})
 const path=(name:string)=>join(dir,name)
 const record=(stage:string,event:string)=>appendFileSync(path('events.jsonl'),JSON.stringify({stage,event,at:new Date(),pid:process.pid})+'\n')

 // Validate file/test groups
 for(const f of [c.file,c.test])group(f,(f===c.test))

 // Enforce siblings: valid paths, unique, root *.js non-overlap with file/test, max 8 allowlist
 const rootFiles=new Set([...group(c.file),...group(c.test,true)])
 const siblingSet=new Set<string>()
 for(const s of c.siblings){
  if(!/^[\w-]+(?:\/[\w-]+)*\.(?:js|mjs|ts)$/.test(s)||/(test|fixture|node_modules)/.test(s))throw Error('Invalid sibling: '+s)
  if(siblingSet.has(s.toLowerCase()))throw Error('Duplicate sibling: '+s)
  siblingSet.add(s.toLowerCase())
  // Root *.js non-overlap: siblings that are root-level .js must not overlap with file or test
  group(s); if([...rootFiles].some(f=>f.toLowerCase()===s.toLowerCase()))throw Error('Sibling overlaps source or test: '+s)
 }
 if(typeof c.repair!=='boolean'||!Array.isArray(c.siblings)||!c.siblings.length||c.siblings.length>8)throw Error('Too many siblings: max 8')

 // Resolve commits upfront
 const fixedSha=revision(c.repo,c.fix)
 const targetSha=revision(c.repo,c.target)
 const resolvedRepo=resolve(c.repo)
 const resolved:ResolvedSpec={...c,fix:fixedSha,target:targetSha,repo:resolvedRepo}

 const configPath=path('config.json')
 if(resume){
  // Immutable config guard: config must match resolved spec
  if(!existsSync(configPath))throw Error('No config found for resume')
  const saved=loadJson(configPath) as ResolvedSpec
  if(JSON.stringify(saved)!==JSON.stringify(resolved))
   throw Error('Config mismatch on resume - run is immutable')
 }else{
  json(configPath,resolved)
 }

 // Snapshots needed by multiple stages
 const witnessText=snapshot(resolvedRepo,fixedSha,c.test)
 const original=snapshot(resolvedRepo,targetSha,c.file)

 const runtime=new OmegaRuntime()

 type HistoryData={before:{pass:boolean,count:number,failures:string[],witness:string},after:{pass:boolean,count:number,failures:string[],witness:string}}
 type InvData={siblingRanked:{sibling:string,score:number}[],checks:{pass:boolean,count:number,failures:string[],witness:string},stable:boolean,related:{terms:string[],files:number,inspected:number,ranked:Array<{file:string,shared:string[],score:number,hash:string,status:string}>}}

 // Historian: fail-to-pass check
 const historianStage=async()=>{
  const parent=revision(resolvedRepo,fixedSha+'^')
  const a=probe(path('parent'),c.file,snapshot(resolvedRepo,parent,c.file),c.test,witnessText)
  const b=probe(path('fixed'),c.file,snapshot(resolvedRepo,fixedSha,c.file),c.test,witnessText)
  if(a.pass||!b.pass||a.count!==b.count)throw Error('No valid fail-to-pass historical witness')
  return {before:a,after:b}
 }

 // Investigator: target reproducibility + independent sibling ranking via indexer
 const investigatorStage=async()=>{
  const checks=probe(path('target'),c.file,original,c.test,witnessText)
  const repeat=probe(path('repeat'),c.file,original,c.test,witnessText)
  const stable=checks.pass===repeat.pass&&checks.count===repeat.count&&JSON.stringify(checks.failures)===JSON.stringify(repeat.failures)

  // Independent sibling ranking by shared symbols via indexer
  // Extract changed symbols from the fix diff
  const parentSha=revision(resolvedRepo,fixedSha+'^')
  const patch=git(resolvedRepo,'diff','--no-ext-diff','--no-textconv','-U0',parentSha,fixedSha,'--',c.file)
  const changed=patch.split('\n').filter((l:string)=>/^[+-][^+-]/.test(l)).map((l:string)=>l.slice(1)).join('\n')
  const terms=symbols(c.file,changed)

  // Rank ALL siblings by shared symbols
  const siblingRanked:Array<{sibling:string,shared:string[],score:number,hash:string}>=[]
  for(const s of c.siblings){
   try{
    const sibText=snapshot(resolvedRepo,targetSha,s)
    const sibSymbols=symbols(s,sibText)
    const shared=[...terms].filter((t:string)=>sibSymbols.has(t))
    siblingRanked.push({sibling:s,shared,score:shared.length,hash:hash(sibText)})
   }catch{continue}
  }
  siblingRanked.sort((a,b)=>b.score-a.score)

  // Also get the broader related files from indexer for context
  const rel=related(resolvedRepo,fixedSha,targetSha,c.file)

  return {checks,stable,related:rel,siblingRanked}
 }

 // Register historian and investigator tools - parallel execution
 const stages:{[k:string]:()=>Promise<unknown>}={historian:historianStage,investigator:investigatorStage}

 let failure:unknown
 for(const name of Object.keys(stages)){
  runtime.tools.register({
   name,
   description:name,
   inputSchema:{type:'object',properties:{}},
   execute:async()=>{
    if(existsSync(path(name+'.json')))return {artifact:name}
    record(name,'started')
    try{
     const value=await stages[name]()
     json(path(name+'.tmp'),value)
     renameSync(path(name+'.tmp'),path(name+'.json'))
     record(name,'finished')
     return {artifact:name}
    }catch(e:unknown){
     failure=e
     record(name,'error')
     throw e
    }
   }
  })
 }

 // Join: reads both JSON files, calls investigatePair with actual witness text
 runtime.tools.register({
  name:'join',
  description:'join',
  inputSchema:{type:'object',properties:{}},
  execute:async()=>{
   const histData:HistoryData=existsSync(path('historian.json'))?loadJson(path('historian.json')):{} as HistoryData
   const invData:InvData=existsSync(path('investigator.json'))?loadJson(path('investigator.json')):{} as InvData

   const results:unknown[]=[]
   if(!invData.stable||!invData.checks.pass||invData.siblingRanked.length!==c.siblings.length)throw Error('Missing sibling or unstable target control')
   record('join','started')
   for(const {sibling} of invData.siblingRanked){
    try{
     const evidence_dir=join(dir,hash(sibling).slice(0,16)+'-evidence')
     record(sibling,'started'); const result=await investigatePair({
      repo:resolvedRepo,
      target:targetSha,
      sibling,
      file:c.file,
      test:c.test,
      witness:witnessText,
      history:{before:histData.before},
      dir:evidence_dir,
      repair:c.repair
     })
     json(join(evidence_dir,'result.json'),result); results.push(result);record(sibling,'finished')
    }catch(e:unknown){
     record(sibling,'error');results.push({sibling,error:String(e)})
    }
   }

   const report={config:resolved,results,history:histData,ranked:invData.related,siblingRanked:invData.siblingRanked}
   json(path('report.json'),report);record('join','finished')
   return {artifact:'report'}
  }
 })

 // Build parallel workflow: historian and investigator run in parallel, then join
 const workflow:AgentWorkflow={
  id:'antibody-discover-v1',
  name:'Discovery workflow',
  entryNodeIds:['start'],
  outputNodeId:'end',
  nodes:[
   {id:'start',kind:'input'},
   {id:'historian',kind:'tool',config:{tool:'historian'}},
   {id:'investigator',kind:'tool',config:{tool:'investigator'}},
   {id:'join',kind:'tool',config:{tool:'join'}},
   {id:'end',kind:'output'}
  ],
  edges:[
   {source:'start',target:'historian',id:'edge0'},
   {source:'start',target:'investigator',id:'edge1'},
   {source:'historian',target:'join',id:'edge2'},
   {source:'investigator',target:'join',id:'edge3'},
   {source:'join',target:'end',id:'edge4'}
  ]
 }

 // Durable resume with sync onCheckpoint, identical to main.ts pattern
 const checkpoint=path('omega.json')
 const runner=new AgentWorkflowRunner({
  runtime,
  durability:'sync',
  onCheckpoint:async(cp:unknown)=>{
   if(failure)return
   json(checkpoint+'.tmp',cp)
   renameSync(checkpoint+'.tmp',checkpoint)
   const stopAfter=process.env.ANTIBODY_STOP_AFTER
   if(stopAfter==='historian'&&existsSync(path('historian.json')))process.exit(75)
  }
 })

 const lock=path('running.pid')
 if(existsSync(lock)){
  const pid=Number(readFileSync(lock,'utf8'))
  try{process.kill(pid,0);throw Error('Run already active')}catch(e:unknown){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e}
  unlinkSync(lock)
 }
 writeFileSync(lock,String(process.pid),{flag:'wx'})

 try{
  const input={input:{id:'discover'}}
  if(resume&&existsSync(checkpoint))await runner.resume(workflow,input,{checkpoint:loadJson(checkpoint)})
  else await runner.run(workflow,input)
  if(failure)throw failure
 }finally{
  unlinkSync(lock)
 }

 return loadJson(path('report.json'))
}
