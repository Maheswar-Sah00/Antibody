import {mkdtempSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {git,put,group,snapshot,candidate,verifyPatch,hash} from '../src/live/tools.ts'
const root=mkdtempSync(join(tmpdir(),'antibody-queue-multi-'))
const code='src/export.js,src/selection.js'
const tests='tests/export.test.js,tests/selection.test.js'
assert.throws(()=>group('foo.js,../private.ts'))
assert.throws(()=>group('mod.js,MOD.js'))
assert.throws(()=>group('tests/example.js'))
git(root,'init','-q','--initial-branch=main')
for(const fixed of [false,true]){
 put(root,'src/export.js',"import {select} from './selection.js'\nexport const exportRows = (rows, selection) => select(rows,selection).join(',')\n")
 put(root,'src/selection.js','export const select = (all,selection) => '+(fixed?'selection ?? all':'selection?.length ? selection : all')+'\n')
 put(root,'tests/export.test.js',"import test from 'node:test';import assert from 'node:assert/strict';import {exportRows} from '../src/export.js';test('default',()=>assert.equal(exportRows([1,2]),'1,2'))\n"+(fixed?"test('empty filter',()=>assert.equal(exportRows([1,2],[]),''))\n":''))
 put(root,'tests/selection.test.js',"import test from 'node:test';import assert from 'node:assert/strict';import {select} from '../src/selection.js';test('one row',()=>assert.deepEqual(select([1,2],[2]),[2]))\n"+(fixed?"test('empty selection',()=>assert.deepEqual(select([1,2],[]),[]))\n":''))
 git(root,'add','.')
 git(root,'-c','user.name=Tester','-c','user.email=test@local.invalid','commit','-m',fixed?'Empty selection must export no rows. Omitted selection keeps all.':'Initial')
}
const before=snapshot(root,'HEAD^',code),after=snapshot(root,'HEAD',code)
candidate(join(root,'candidate'),code,before,after)
verifyPatch(code,before,join(root,'repair.patch'),hash(after))
const paid=process.argv.includes('--paid')
const result=spawnSync(process.execPath,['src/live/main.ts','run',root,'HEAD',paid?'HEAD^':'HEAD',code,tests],{encoding:'utf8',timeout:1000000})
console.log(result.stdout)
assert.equal(result.status,0,result.stderr)
const id=result.stdout.match(/Live run ([a-f0-9-]{36})/)?.[1]
assert.ok(id)
const report=JSON.parse(readFileSync(join('runs',id,'report.json'),'utf8'))
assert.equal(report.history.before.failures.length,2)
assert.equal(report.history.after.count,4)
assert.equal(report.state,paid?'REVIEW_READY':'NOT_REPRODUCED')
console.log('Multi-file Git replay passed')
