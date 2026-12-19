import {existsSync,appendFileSync,readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
const path='runs/nightshift/'
const log=path+'legacy.jsonl'
const load=f=>existsSync(f)?readFileSync(f,'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x)):[]
const seen=new Set(load(log).map(x=>x.fix))
const start=load(path+'events.jsonl')[0].time
while(Date.now()<start+22000000){
 const events=load(path+'events.jsonl')
 for(const e of events){
  if(e.state!=='INCONCLUSIVE'||seen.has(e.fix))continue
  const witness='runs/'+e.id+'/parent/test.js'
  if(!existsSync(witness)||!readFileSync(witness,'utf8').includes("from 'ava'"))continue
  const t=Date.now()
  const p=spawnSync(process.execPath,['src/live/main.ts','run','runs/targets/pretty-ms',e.fix,'HEAD'],{windowsHide:true,env:{...process.env,ANTHROPIC_API_KEY:''},encoding:'utf8',timeout:240000})
  const id=p.stdout.match(/Live run ([a-f0-9-]{36})/)?.[1]
  const report='runs/'+id+'/report.json'
  const state=existsSync(report)?JSON.parse(readFileSync(report,'utf8')).state:'INCONCLUSIVE'
  appendFileSync(log,JSON.stringify({parent:e.id,fix:e.fix,id,state,at:new Date().toISOString(),ms:Date.now()-t})+'\n')
  seen.add(e.fix)
 }
 if(events.at(-1).event==='completed')break
 await wait(60000)
}
