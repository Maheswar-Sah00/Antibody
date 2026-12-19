import {readFileSync,appendFileSync,writeFileSync,existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {git,revision} from '../src/live/tools.ts'
const base='runs/nightshift/'
const read=f=>existsSync(base+f)?readFileSync(base+f,'utf8').split('\n').filter(Boolean).map(JSON.parse):[]
const repo='runs/targets/pretty-ms'
const commits=git(repo,'log','--no-merges','--format=COMMIT:%H','--name-only','--','index.js','test.js').split('COMMIT:').slice(1).filter(x=>x.includes('\nindex.js')&&x.includes('\ntest.js')).map(x=>x.slice(0,40))
function append(event,fields={}){
 const data={time:Date.now(),at:new Date().toISOString(),event,pid:process.pid,...fields}
 appendFileSync(base+'extension.jsonl',JSON.stringify(data)+'\n')
}
const first=read('events.jsonl')[0]
if(!first)throw Error('No shift to extend')
const hour=3600000
const cap=600000
let rounds=0
while(Date.now()-first.time<14*hour){
 const primary=read('events.jsonl')
 const extension=read('extension.jsonl')
 const started=[...primary,...extension].filter(x=>x.event==='started_case')
 const used=new Set(started.map(x=>x.fix))
 const gaps=started.slice(1).map((x,i)=>x.time-started[i].time)
 const monitored=gaps.reduce((sum,gap)=>sum+Math.min(gap,cap),0)
 const summary={start:first.at,through:started.at(-1)?.at,elapsedHours:(Date.now()-first.time)/hour,cappedMonitoringHours:monitored/hour,intervals:gaps.length,unique:used.size,gapsOver11Minutes:gaps.filter(x=>x>660000).map(x=>x/60000),complete:monitored>=6*hour}
 writeFileSync(base+'monitoring.json',JSON.stringify(summary,null,2))
 if(summary.complete){append('monitoring_complete',summary);break}
 if(primary.at(-1).event!=='completed'){
  if(rounds++%5===0)append('worker_check',{latest:primary.at(-1).at})
  await wait(30000)
  continue
 }
 const remaining=Math.max(0,started.at(-1).time+cap-Date.now())
 if(remaining>0){await wait(remaining+100);continue}
 const fix=commits.find(x=>!used.has(x))
 if(!fix)throw Error('Backlog exhausted before six monitored hours')
 append('started_case',{fix,head:revision(repo,'HEAD')})
 const p=spawnSync(process.execPath,['src/live/main.ts','run',repo,fix,'HEAD'],{windowsHide:true,env:{...process.env,ANTHROPIC_API_KEY:''},encoding:'utf8',timeout:420000})
 const id=p.stdout?.match(/Live run ([a-f0-9-]{36})/)?.[1]
 const report='runs/'+id+'/report.json'
 append('case_finished',{id,fix,exit:p.status,state:existsSync(report)?JSON.parse(readFileSync(report,'utf8')).state:'INCONCLUSIVE'})
}
spawnSync(process.execPath,['scripts/report.mjs'],{windowsHide:true})
