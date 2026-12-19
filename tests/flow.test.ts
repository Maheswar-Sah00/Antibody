import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {classify,eligible} from '../src/verify.ts'
import * as fixture from '../fixtures/exports.ts'
test('historical pair',()=>{
  assert.equal(classify(fixture.before),'reproduced')
  assert.equal(classify(fixture.after),'clean')
})
test('empty output shortcut fails positive control',()=>assert.equal(classify(fixture.shortcut),'control failed'))
test('unstable results cannot confirm a finding',()=>{
  let n=0
  assert.equal(classify(()=>[n++]),'unstable')
})
test('fail closed for missing or stale evidence',()=>{
 const good={tests:true,frozen:true,approved:true,sha:'a'.repeat(40),analyzed:'a'.repeat(40),gate:'OK'}
 assert.ok(eligible(good))
 for(const patch of [{analyzed:'b'.repeat(40)},{gate:'UNKNOWN'},{approved:false},{frozen:false},{tests:false}]){
   assert.ok(!eligible({...good,...patch}))
 }
})
test('Omega resumes in another process, preserving the history artifact',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'antibody-test-'))
 const command=(...args:string[])=>spawnSync(process.execPath,[resolve('src/cli.ts'),...args],{encoding:'utf8',cwd,timeout:45000})
 const stopped=command('demo','--stop-after-history')
 assert.equal(stopped.status,75,stopped.stderr)
 const resumed=command('resume')
 assert.equal(resumed.status,0,resumed.stderr)
 const dir=join(cwd,'runs',readFileSync(join(cwd,'runs/latest'),'utf8'))
 const events=readFileSync(join(dir,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
 assert.deepEqual(events.map(e=>e.id),['history','investigate','repair'])
 assert.notEqual(events[0].pid,events[1].pid)
 const report=JSON.parse(readFileSync(join(dir,'report.json'),'utf8'))
 assert.equal(report.repair.publish,false)
 assert.equal(report.investigate.json,'reproduced')
})
