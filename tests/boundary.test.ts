import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
function execute(mode:string,script:string){
 const cwd=mkdtempSync(join(tmpdir(),'antibody-boundary-'))
 mkdirSync(join(cwd,'fixtures'))
 writeFileSync(join(cwd,'fixtures','exports.ts'),'export {}')
 const env={...process.env,ANTHROPIC_API_KEY:'test-only',SONAR_TOKEN:'forbidden'}
 delete (env as NodeJS.ProcessEnv).LOCAL_SONAR_TOKEN
 delete (env as NodeJS.ProcessEnv).LOCAL_SONAR_PASSWORD
 delete (env as NodeJS.ProcessEnv).LOCAL_SONAR_READY
 writeFileSync(join(cwd,'preload.ts'),readFileSync('tests/doubles/isolated.ts'))
 const p=spawnSync(process.execPath,['--import','./preload.ts',resolve('src',script),mode],{cwd,env,encoding:'utf8',timeout:30000})
 return {p,secret:join(cwd,'.env.sonar')}
}
test('private server initialization refuses unsafe bindings, unavailable servers and failed credentials',()=>{
 for(const [mode,reason] of [['exposed','Expected local'],['starting','not ready'],['refused','HTTP 403'],['empty','Missing token'],['ready','']]){
  const {p,secret}=execute(mode,'live/bootstrap.ts')
  if(reason){
   assert.notEqual(p.status,0)
   assert.ok(p.stderr.includes(reason),p.stderr)
   if(existsSync(secret))assert.doesNotMatch(readFileSync(secret,'utf8'),/LOCAL_SONAR_TOKEN=/)
  }else{
   assert.equal(p.status,0,p.stderr)
   assert.match(readFileSync(secret,'utf8'),/LOCAL_SONAR_TOKEN=unit-test-token/)
  }
 }
})
test('Tirion smoke adapter checks output and redacts provider failures',()=>{
 for(const mode of ['success','denied','badjson']){
  const {p}=execute(mode,'tirion.ts')
  assert.equal(p.status===0,mode==='success',p.stderr)
  assert.ok(!p.stderr.includes('test-only'))
 }
})
