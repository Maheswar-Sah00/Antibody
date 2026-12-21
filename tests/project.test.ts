import {test} from 'node:test'
import assert from 'node:assert/strict'
import {selectProject,summarize} from '../src/check-project.ts'
test('only stable survivors become review leads',()=>{
 const statuses=['KILLED','INCONCLUSIVE','UNSTABLE','SURVIVED','KILLED']
 const s=summarize(statuses.map((status,line)=>({status,line,kind:'comparison'})))
 assert.deepEqual(s.leads,[{line:3,kind:'comparison'}])
 assert.equal(s.counts.KILLED,2)
})

test('inspection accepts only explicitly selected checkouts',()=>{
 assert.ok(selectProject('./example',['example']).endsWith('example'))
 for(const path of ['example/sub','example2','example/../other'])assert.throws(()=>selectProject(path,['example']),/trusted checkout/)
})
