import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {scan} from '../src/live/sonar.ts'
import {verifyPatch,hash,revision,git} from '../src/live/tools.ts'
const sha='e'.repeat(40)
test('quality integration rejects invalid or missing evidence',async()=>{
 await assert.rejects(scan('','invalid/','bad'),/Invalid/)
 const dir=mkdtempSync(join(tmpdir(),'gate-'))
 const meta=join(dir,'.scannerwork')
 mkdirSync(meta)
 process.env.LOCAL_SONAR_TOKEN='fake-unit-token'
 writeFileSync(join(meta,'report-task.txt'),'')
 await assert.rejects(scan(dir,'example',sha),/Missing scan/)
})
test('quality API checks exact analysis, retry and stale results',async t=>{
 process.env.LOCAL_SONAR_TOKEN='fake-unit-token'
 let busy=true,revision=sha,status='SUCCESS',latest='current'
 t.mock.method(globalThis,'fetch',async(s:string)=>{
  if(busy){busy=false;throw Error('connection reset')}
  const url=new URL(s)
  assert.equal(url.hostname,'127.0.0.1')
  if(s.includes('ce/component'))return Response.json({current:{analysisId:'current',id:'task'}})
  if(s.includes('ce/task'))return Response.json({task:{status,analysisId:'current'}})
  if(s.includes('qualitygates/'))return Response.json({projectStatus:{status:'OK',conditions:[]}})
  if(s.includes('issues/search'))return Response.json({total:1,issues:[{rule:'example',severity:'BLOCKER'}]})
  return Response.json({analyses:[{key:s.endsWith('ps=1')?latest:'current',revision}]})
 })
 const root=mkdtempSync(join(tmpdir(),'gate-'))
 const gate=await scan(root,'sample',sha)
 assert.equal(gate.analyzed,sha)
 assert.equal(gate.issues[0].severity,'BLOCKER')
 latest='newer'
 await assert.rejects(scan(root,'sample',sha),/superseded/)
 revision='b'.repeat(40)
 await assert.rejects(scan(root,'sample',sha),/mismatch/)
 status='FAILED'
 await assert.rejects(scan(root,'sample',sha),/FAILED/)
})
test('patch integrity and ref validation',()=>{
 const dir=mkdtempSync(join(tmpdir(),'patch-'))
 git(dir,'init','--quiet')
 assert.throws(()=>revision(dir,'--help'))
 assert.throws(()=>revision(dir,'no-such-ref'))
 const patch=join(dir,'test.patch')
 writeFileSync(patch,'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new\n')
 verifyPatch('a.js','old\n',patch,hash('new\n'))
 assert.throws(()=>verifyPatch('a.js','old\n',patch,hash('different')),/does not reproduce/)
})
