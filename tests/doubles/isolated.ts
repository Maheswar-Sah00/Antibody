import child from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const mode=process.argv[2]
const service={Config:{Image:'sonarqube:community'},NetworkSettings:{Ports:{'9000/tcp':[{HostIp:mode==='exposed'?'0.0.0.0':'127.0.0.1',HostPort:'19000'}]}}}
child.execFileSync=(()=>JSON.stringify([service])) as unknown as typeof child.execFileSync
child.spawnSync=((_:string,args:string[],options:any)=>{
 assert.equal(options.env.ANTHROPIC_API_KEY,'test-only')
 assert.ok(!options.env.SONAR_TOKEN)
 assert.ok(args.includes('fail-on-ask'))
 if(mode==='badjson')return {stdout:'bad',stderr:'test-only'}
 if(mode==='success')writeFileSync(join(options.cwd,'check.ts'),'// fake check')
 return {status:mode==='denied'?1:0,stdout:JSON.stringify({error:'test-only'})}
}) as unknown as typeof child.spawnSync
syncBuiltinESMExports()
let changed=false
globalThis.fetch=async(url,opts)=>{
 if(mode==='exposed')throw Error('Contacted exposed service')
 const endpoint=String(url)
 if(endpoint.endsWith('/status'))return Response.json({status:mode==='starting'?'STARTING':'UP'})
 const body=opts?.body as URLSearchParams
 if(endpoint.endsWith('change_password')){
  assert.ok((body.get('password')?.length??0)>40)
  changed=true
  return new Response('',{status:mode==='refused'?403:200})
 }
 assert.ok(changed)
 assert.ok(endpoint.endsWith('user_tokens/generate'))
 return Response.json(mode==='empty'?{}:{token:'unit-test-token'})
}
export {}
