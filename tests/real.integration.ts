// Explicitly opted-in test. Requires Docker, the local scanner, Tirion and a paid model.
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
function run(script:string,...args:string[]){
 const p=spawnSync(process.execPath,['src/live/'+script+'.ts',...args],{encoding:'utf8',timeout:1100000,windowsHide:true})
 console.log(p.stdout)
 if(p.status!==0)throw Error(p.stderr.slice(-1200))
 return p.stdout
}
const repo='runs/targets/pretty-ms'
const log=run('main','run',repo,'c77bbd0','c77bbd0^')
const id=log.match(/Live run ([a-f0-9-]{36})/)?.[1]
assert.ok(id)
const result=JSON.parse(readFileSync(join('runs',id,'report.json'),'utf8'))
assert.equal(result.state,'REVIEW_READY')
assert.equal(result.history.before.pass,false)
assert.equal(result.history.after.pass,true)
assert.equal(result.investigation.native.pass,true)
assert.equal(result.attempts.at(-1).evaluation.run.count,59)
assert.match(run('recheck',id),/Verified patch and gate/)
console.log('Integration passed',id)
