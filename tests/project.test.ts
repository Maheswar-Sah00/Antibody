import {test} from 'node:test'
import assert from 'node:assert/strict'
import {summarize} from '../src/check-project.ts'
test('only stable survivors become review leads',()=>{
 const statuses=['KILLED','INCONCLUSIVE','UNSTABLE','SURVIVED','KILLED']
 const s=summarize(statuses.map((status,line)=>({status,line,kind:'comparison'})))
 assert.deepEqual(s.leads,[{line:3,kind:'comparison'}])
 assert.equal(s.counts.KILLED,2)
})
