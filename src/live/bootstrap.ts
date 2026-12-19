// One-time initialization of Antibody's own private, loopback-only Community instance.
import {randomBytes} from 'node:crypto'
import {existsSync,writeFileSync,appendFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const url='http://127.0.0.1:19000'
const dockerPath=process.platform==='win32'?'C:/Program Files/Docker/Docker/resources/bin/docker.exe':'/usr/bin/docker'
const info=JSON.parse(execFileSync(dockerPath,['inspect','antibody-sonar'],{encoding:'utf8'}))[0]
const ports=info.NetworkSettings.Ports['9000/tcp']
if(ports?.length!==1||ports[0].HostIp!=='127.0.0.1'||ports[0].HostPort!=='19000'||info.Config.Image!=='sonarqube:community')throw Error('Expected local Antibody server only')
const file='.env.sonar'
if(existsSync(file))process.loadEnvFile(file)
if(process.env.LOCAL_SONAR_TOKEN)throw Error('Local token already configured')
let pass=process.env.LOCAL_SONAR_PASSWORD
const status=await fetch(url+'/api/system/status').then(r=>r.json()) as {status:string}
if(status.status!=='UP')throw Error('SonarQube not ready: '+status.status)
async function post(path:string,data:Record<string,string>,pwd:string){
 const auth=Buffer.from('admin:'+pwd).toString('base64')
 const res=await fetch(url+'/api/'+path,{method:'POST',redirect:'error',headers:{Authorization:'Basic '+auth},body:new URLSearchParams(data)})
 if(!res.ok)throw Error(path+' HTTP '+res.status)
 return res.text()
}
if(!pass || !process.env.LOCAL_SONAR_READY){
 if(!pass){
  pass=randomBytes(24).toString('hex')+'!Xa5'
  writeFileSync(file,'LOCAL_SONAR_PASSWORD='+pass+'\n',{flag:'wx',mode:0o600})
 }
 await post('users/change_password',{login:'admin',previousPassword:'admin',password:pass},'admin')
 appendFileSync(file,'LOCAL_SONAR_READY=1\n')
}
const token=JSON.parse(await post('user_tokens/generate',{name:'antibody-local-'+Date.now()},pass)).token
if(!token)throw Error('Missing token')
appendFileSync(file,'LOCAL_SONAR_TOKEN='+token+'\n')
console.log('Local server initialized. Private settings in ignored .env.sonar.')
