import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {git,revision} from '../src/live/tools.ts'
test('scout checks real Git snapshots, rejects signature mismatches and never executes candidates',()=>{
 const repo=mkdtempSync(join(tmpdir(),'ab-scout-'))
 const put=(f:string,s:string)=>writeFileSync(join(repo,f+'.js'),s)
 const commit=()=>{git(repo,'add','.');git(repo,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','snapshot')}
 git(repo,'init')
 const original='export default function transform(x){return x||1}'
 for(const n of ['first','csv','test','second'])put(n,original)
 put('wrong',original.replace('(x)','(x,y)'))
 put('other',original.replace('transform','calculate'))
 put('external',"import x from './first.js';"+original)
 put('z',"throw Error('never run'); export default function transform(x){return Math.ceil(x)}")
 commit()
 put('csv','export default function transform(x){return Math.ceil(x)}')
 commit()
 const spec=JSON.parse(execFileSync(process.execPath,['src/live/scout.ts',repo,'HEAD','HEAD','csv.js','test.js'],{encoding:'utf8'}))
 assert.deepEqual(spec.siblings,['z.js','first.js','second.js'])
 assert.equal(spec.target,revision(repo,'HEAD'))
 assert.equal(spec.repair,false)
})
