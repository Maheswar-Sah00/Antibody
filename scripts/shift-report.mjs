import {readFileSync,existsSync,writeFileSync} from 'node:fs'
const dir='runs/nightshift/'
const lines=f=>existsSync(dir+f)?readFileSync(dir+f,'utf8').split('\n').filter(Boolean).map(JSON.parse):[]
const log=lines('events.jsonl'),legacy=lines('legacy.jsonl')
if(!log.length)throw Error('Shift has not started')
const cases=log.filter(x=>x.event==='case_finished')
const supplemental=new Map(legacy.map(x=>[x.parent,x]))
const rows=cases.map(c=>{
 const extra=supplemental.get(c.id)
 const ref=extra?.id??c.id
 const base='runs/'+ref+'/'
 const report=existsSync(base+'report.json')?JSON.parse(readFileSync(base+'report.json','utf8')):null
 return {fix:c.fix,initial:c.state,originalRun:c.id,followUp:extra?.id,outcome:report?.state??'INCONCLUSIVE',target:report?.config.target,assertions:report?.history.after.count,report:report?'../'+ref+'/report.html':undefined}
})
const counts={}
for(const row of rows)counts[row.outcome]=(counts[row.outcome]??0)+1
const elapsed=(log.at(-1).time-log[0].time)/1000
const complete=log.at(-1).event==='completed'&&elapsed>=21600
const result={start:log[0].at,lastEvent:log.at(-1).at,complete,elapsedSeconds:elapsed,primaryCaseSeconds:cases.reduce((t,c)=>t+c.elapsedMs,0)/1000,supplementalCaseSeconds:legacy.reduce((t,c)=>t+c.ms,0)/1000,uniqueFixes:new Set(rows.map(x=>x.fix)).size,counts,rows}
writeFileSync(dir+'audit.json',JSON.stringify(result,null,2))
const table=rows.map(x=>'| '+x.fix.slice(0,10)+' | '+x.initial+' | '+(x.followUp?'AVA':'—')+' | '+(x.report?'['+x.outcome+']('+x.report+')':x.outcome)+' | '+(x.assertions??'—')+' |').join('\n')
const title=complete?'Six-hour run completed':'Six-hour run in progress'
const text=['# Antibody · '+title,'','Repository: sindresorhus/pretty-ms. Each scheduled case uses a distinct historical fix against the pinned local checkout. Remote references are monitored without pulling changes.','','Start UTC: '+result.start+'  ','Last event UTC: '+result.lastEvent+'  ','Elapsed: '+elapsed.toFixed(1)+' seconds  ','Primary case time: '+result.primaryCaseSeconds.toFixed(1)+' seconds  ','Supplemental AVA time: '+result.supplementalCaseSeconds.toFixed(1)+' seconds  ','Unique fixes: '+result.uniqueFixes,'','Elapsed includes scheduled waits. Supplemental investigations run separately and may overlap. An inconclusive result does not certify a clean revision. NOT_REPRODUCED refers to matching historical test failures only.','','| Fix | First pass | Retry | Latest evidence | Tests |','|---|---|---|---|---:|',table].join('\n')
writeFileSync(dir+'MORNING.md',text+'\n')
console.log(title,elapsed,result.uniqueFixes,counts)
