import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {verdict} from '../src/live/verdict.ts'
import {candidate,git,snapshot,pathCheck,revision} from '../src/live/tools.ts'
import {symbols} from '../src/live/indexer.ts'
import {render} from '../src/live/report.ts'
test('real decision policy cannot promote stale evidence',()=>{
 const ok={parentFailed:true,fixedPassed:true,targetFailed:true,candidatePassed:true,testsFrozen:true,sha:'1'.repeat(40),analyzed:'1'.repeat(40),gate:'OK'}
 assert.equal(verdict(ok),'REVIEW_READY')
 for(const change of [{parentFailed:false},{fixedPassed:false},{targetFailed:false},{candidatePassed:false},{testsFrozen:false},{analyzed:'0'.repeat(40)},{gate:'ERROR'}]) assert.notEqual(verdict({...ok,...change}),'REVIEW_READY')
})
test('isolated commit produces an applicable patch',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ab-patch-'))
 const project=join(dir,'project')
 const id=candidate(project,'index.js','export default 0\n','export default 1\n')
 assert.equal(revision(project,'HEAD'),id)
 assert.equal(snapshot(project,id,'index.js'),'export default 1\n')
 git(project,'apply','--reverse','--check','../repair.patch')
 assert.match(readFileSync(join(dir,'repair.patch'),'utf8'),/diff --git/)
})
test('unsafe paths cannot be exported',()=>{
 for(const name of ['../escape.js','/etc/passwd','.env','C:\\file.js','node_modules/x.js','a/../../b.ts'])assert.throws(()=>pathCheck(name))
})
test('symbol extraction ignores irrelevant comments',()=>{
 const terms=symbols('test.ts','// unrelated\nexport const selectRows = (rows: number[]) => rows.length')
 assert.ok(terms.has('selectRows')&&!terms.has('unrelated'))
})
test('repository content is escaped in report',()=>{
 const html=render({state:'INCONCLUSIVE',attempts:[],config:{},history:{contract:'<script>alert(1)</script>',after:{}},investigation:{checks:{failures:[]},head:{pass:true}}})
 assert.ok(!html.includes('<script>'))
})
