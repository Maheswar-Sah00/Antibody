import {readFileSync,existsSync,writeFileSync} from 'node:fs'
const root='runs/nightshift/'
const lines=name=>existsSync(root+name)?readFileSync(root+name,'utf8').split('\n').filter(Boolean).map(JSON.parse):[]
const primary=lines('events.jsonl')
const extra=lines('extension.jsonl')
const retries=lines('legacy.jsonl')
const monitored=JSON.parse(readFileSync(root+'monitoring.json','utf8'))
const initial=primary.filter(e=>e.event==='case_finished')
const makeup=extra.filter(e=>e.event==='case_finished')
const rows=[...initial,...makeup].map(e=>{
 const retry=retries.find(t=>t.parent===e.id)
 const latest=retry??e
 const id=latest.id
 const result=existsSync('runs/'+id+'/report.json')?JSON.parse(readFileSync('runs/'+id+'/report.json','utf8')):null
 const outcome=result?.state??'INCONCLUSIVE'
 return {fix:e.fix,phase:initial.includes(e)?'Original':'Make-up',original:e.state,retry:retry?.state,id,outcome,verified:!!result}
})
const byState=rows.reduce((a,r)=>{a[r.outcome]=(a[r.outcome]??0)+1;return a},{})
const summary={primaryElapsedSeconds:(primary.at(-1).time-primary[0].time)/1000,primaryCount:initial.length,makeupCount:makeup.length,byState,monitored,rows}
const h=monitored.cappedMonitoringHours
const minutes=Math.floor(h*60)
const text=['# Antibody · Night Shift audit','','Historical checks on [pretty-ms](https://github.com/sindresorhus/pretty-ms). The application ran locally on Windows with Docker. No changes were pushed upstream.','',
'Original elapsed window: '+summary.primaryElapsedSeconds.toFixed(1)+' seconds. Windows standby interrupted the cadence. This was not six hours of uninterrupted computation.','',
'Intervals longer than 11 minutes: '+monitored.gapsOver11Minutes.map(x=>x.toFixed(1)+' min').join(', ')+'.','',
'Monitoring estimate: '+Math.floor(minutes/60)+'h '+minutes%60+'m across both windows. Each interval contributes at most ten minutes. This includes scheduled waiting and is not CPU time.','',
'Original cases: '+initial.length+'. Make-up cases: '+makeup.length+'. Supplemental AVA attempts: '+retries.length+'.','',
'Latest decisions: '+Object.entries(byState).map(([k,v])=>k+' '+v).join(', ')+'. An inconclusive case is not a pass. NOT_REPRODUCED means no matching failure under the selected historical tests.','',
'| Historical fix | Phase | First attempt | AVA retry | Final review |','|---|---|---|---|---|',
...rows.map(r=>'| ['+r.fix.slice(0,9)+'](https://github.com/sindresorhus/pretty-ms/commit/'+r.fix+') | '+r.phase+' | '+r.original+' | '+(r.retry??'—')+' | '+(r.verified?'['+r.outcome+'](../'+r.id+'/report.html)':r.outcome)+' |'),
'','[Original log](events.jsonl) · [AVA retries](legacy.jsonl) · [Make-up log](extension.jsonl) · [Timing](monitoring.json)'].join('\n')
writeFileSync(root+'FINAL.md',text+'\n')
writeFileSync(root+'final-audit.json',JSON.stringify(summary,null,2))
console.log(summary.primaryCount,summary.makeupCount,summary.byState,monitored.complete)
