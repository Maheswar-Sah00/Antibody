import {readFileSync} from 'node:fs'
const load=name=>readFileSync('runs/continuous/active/'+name+'.jsonl','utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
const events=load('events')
const results=load('results')
for(const e of events){
 if(!/^(shift_start|shift_end|gap_abort|job_start|job_end|job_error|heartbeat|stage_end|stage_error)$/.test(e.event))continue
 console.log('SHIFT_EVENT',JSON.stringify([e.timestamp,e.event,e.job_id,e.stage,e.duration_ms]))
}
for(const r of results)console.log('SHIFT_RESULT',JSON.stringify([r.at,r.id,r.repo,r.status,r.tests,r.zone,r.line,r.mutation,r.kind]))
if(events.at(-1)?.interrupted||!results.some(r=>r.status==='KILLED')||events.some(e=>e.event==='gap_abort'))throw Error('Review required')
