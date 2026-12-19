import {appendFileSync,existsSync,readFileSync,mkdirSync,writeFileSync,cpSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {git,revision} from '../src/live/tools.ts'
const repo=resolve('runs/targets/pretty-ms')
const folder=resolve('runs/nightshift')
mkdirSync(folder,{recursive:true})
const file=join(folder,'events.jsonl')
const events=existsSync(file)?readFileSync(file,'utf8').trim().split('\n').map(x=>JSON.parse(x)):[]
const start=events[0]?.time??Date.now()
const emit=(event,fields={})=>{
 const e={time:Date.now(),at:new Date().toISOString(),event,pid:process.pid,...fields}
 appendFileSync(file,JSON.stringify(e)+'\n')
 events.push(e)
 console.log(e.at,event,fields.state??'')
}
if(!events.length){
 cpSync('src',join(folder,'src'),{recursive:true})
 emit('started',{repository:'sindresorhus/pretty-ms',head:revision(repo,'HEAD'),hours:6,intervalMinutes:10})
}else if(events.at(-1).event==='completed')process.exit(0)
else emit('resumed')
const processed=new Set(events.filter(x=>x.event==='started_case').map(x=>x.fix))
const gitHistory=git(repo,'log','--no-merges','--format=COMMIT:%H','--name-only','--','index.js','test.js')
const fixes=gitHistory.split('COMMIT:').slice(1).filter(x=>x.includes('\nindex.js')&&x.includes('\ntest.js')).map(x=>x.slice(0,40))
emit('backlog',{count:fixes.length})
const end=start+21600000
let next=Date.now()
do{
 const tick=Date.now()
 try{
  const upstream=git(repo,'ls-remote','origin','HEAD').split(/\s/)[0]
  const head=revision(repo,'HEAD')
  emit('patrol',{head,upstream,remaining:fixes.filter(f=>!processed.has(f)).length})
 }catch{emit('offline_check',{head:revision(repo,'HEAD')})}
 const fix=fixes.find(x=>!processed.has(x))
 if(fix){
  processed.add(fix)
  emit('started_case',{fix})
  const env={...process.env}
  const attempts=events.filter(e=>e.modelAttempt).length
  if(attempts>=3)env.ANTHROPIC_API_KEY=''
  const p=spawnSync(process.execPath,[join(folder,'src/live/main.ts'),'run',repo,fix,'HEAD'],{encoding:'utf8',env,timeout:900000,windowsHide:true})
  const id=p.stdout?.match(/Live run ([a-f0-9-]{36})/)?.[1]
  const root=id?join('runs',id):''
  const report=root&&existsSync(join(root,'report.json'))?JSON.parse(readFileSync(join(root,'report.json'),'utf8')):null
  const state=report?.state??'INCONCLUSIVE'
  emit('case_finished',{id,fix,state,exit:p.status,modelAttempt:Boolean(root&&existsSync(join(root,'attempt1'))),elapsedMs:Date.now()-tick})
 }
 if(tick>=end)break
 next=Math.min(end,Math.max(Date.now(),next+600000))
 await wait(Math.max(0,next-Date.now()))
}while(true)
const outcomes=events.filter(e=>e.event==='case_finished')
const report={started:events[0].at,elapsedSeconds:(Date.now()-start)/1000,completedCases:outcomes.length,workSeconds:outcomes.reduce((s,x)=>s+x.elapsedMs,0)/1000,outcomes}
writeFileSync(join(folder,'summary.json'),JSON.stringify(report,null,2))
emit('completed',{cases:outcomes.length})
spawnSync(process.execPath,['scripts/report.mjs'],{windowsHide:true})
