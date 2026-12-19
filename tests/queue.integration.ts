import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {git,hash} from '../src/live/tools.ts'
const repo=mkdtempSync(join(tmpdir(),'antibody-queue-'))
git(repo,'init','-q','--initial-branch=main')
for (const version of [0,1]){
 writeFileSync(join(repo,'index.js'),'export default function lengthOfRows(rows) {return rows.length + '+(1-version)+'}\n')
 writeFileSync(join(repo,'sibling.js'),'export function lengthOfRows(rows){return rows.length}\n')
 writeFileSync(join(repo,'test.js'),"import lengthOfRows from './index.js'; import {test} from 'node:test'; import assert from 'node:assert/strict'; test('empty',()=>assert.equal(lengthOfRows([]),"+(1-version)+"))\n")
 git(repo,'add','.')
 git(repo,'-c','user.name=Tester','-c','user.email=test@local.invalid','commit','-m',version?'Fix length':'Start')
}
const invoke=(...args:string[])=>{
 const p=spawnSync(process.execPath,args,{encoding:'utf8',timeout:210000})
 assert.equal(p.status,0,p.stderr)
 return p.stdout
}
assert.match(invoke('src/live/main.ts','discover',repo),/Fix length/)
assert.match(invoke('src/live/queue.ts',repo,'0','1'),/NOT_REPRODUCED/)
assert.doesNotMatch(invoke('src/live/queue.ts',repo,'0','1'),/NOT_REPRODUCED/)
const ledger=JSON.parse(readFileSync(join('runs','memory',hash(repo).slice(0,16),'incidents.json'),'utf8'))
const incident=ledger[Object.keys(ledger)[0]]
const report=JSON.parse(readFileSync(join('runs',incident.id,'report.json'),'utf8'))
assert.equal(report.investigation.related.ranked[0].file,'sibling.js')
assert.equal(report.attempts.length,0)
console.log('Discovery, ranking and duplicate suppression passed')
