import {existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {command,cleanEnv,read} from './tools.ts'
import {setTimeout as delay} from 'node:timers/promises'
const host='http://127.0.0.1:19000'
export async function scan(dir:string,key:string,sha:string){
 if(!/^[a-z0-9_-]+$/.test(key)||!/^[0-9a-f]{40}$/.test(sha))throw Error('Invalid scan input')
 if(!process.env.LOCAL_SONAR_TOKEN&&existsSync('.env.sonar'))process.loadEnvFile('.env.sonar')
 const token=process.env.LOCAL_SONAR_TOKEN
 if(!token)throw Error('Local SonarQube token missing')
 const api=async (path:string)=>{
   const [route,query]=path.split('?')
   const endpoints=new Map(['ce/component','ce/task','project_analyses/search','qualitygates/project_status','issues/search'].map(name=>[name,host+'/api/'+name]))
   const base=endpoints.get(route)
   if(!base)throw Error('Unrecognized SonarQube route')
   const url=new URL(base)
   url.search=new URLSearchParams(query).toString()
   const request=()=>fetch(url.href,{headers:{Authorization:'Bearer '+token,Connection:'close'},signal:AbortSignal.timeout(15000),redirect:'error'})
   const res=await request().catch(async()=>{await delay(800);return request()})
   if(!res.ok)throw Error('SonarQube '+path.split('?')[0]+' HTTP '+res.status)
   return await res.json() as any
 }
 const metadata=join(dir,'.scannerwork','report-task.txt')
 const storeTask=(id:string)=>{
  mkdirSync(join(dir,'.scannerwork'),{recursive:true})
  writeFileSync(metadata,'ceTaskId='+id+'\n')
 }
 if(!existsSync(metadata)){
  try{
   const latest=(await api('project_analyses/search?project='+key+'&ps=1')).analyses[0]
   if(latest?.revision===sha){
    const {current}=await api('ce/component?component='+key)
    if(current?.analysisId===latest.key)storeTask(current.id)
   }
  }catch(e){if(!String(e).includes('HTTP 404'))throw e}
 }
 if(!existsSync(metadata)){
  const p=command('docker',['run','--rm','--network','container:antibody-sonar','-e','SONAR_TOKEN','-e','SONAR_HOST_URL=http://localhost:9000','-v',resolve(dir)+':/usr/src','-v','antibody-scanner-v2-'+(key==='antibody-local-engine'?'engine':'repairs')+':/opt/sonar-scanner/.sonar/cache','sonarsource/sonar-scanner-cli:latest','-Dsonar.projectKey='+key,'-Dsonar.scm.revision='+sha,'-Dsonar.sources=.','-Dsonar.exclusions=**/node_modules/**,**/runs/**,**/coverage/**','-Dsonar.sourceEncoding=UTF-8'],dir,{...cleanEnv(),SONAR_TOKEN:token},360000)
  const receipt=(p.stdout+p.stderr).match(/api\/ce\/task\?id=([a-zA-Z0-9_-]+)/)
  if(!existsSync(metadata)&&receipt&&p.status===0)storeTask(receipt[1])
  if(!existsSync(metadata))throw Error('Scanner failed: '+(p.stdout+p.stderr).replaceAll(token,'[private]').split('\n').filter(s=>/ERROR|Caused by|Exception|failed/i.test(s)).join('\n').slice(0,1600))
 }
 const task=read(metadata).match(/^ceTaskId=([^\s]+)/m)?.[1]
 if(!task)throw Error('Missing scan task')
 for(let n=0;n<100;n++){
  const {task:t}=await api('ce/task?id='+encodeURIComponent(task))
  if(t.status==='SUCCESS'){
   const log=await api('project_analyses/search?project='+key+'&ps=20')
   const analyzed=log.analyses.find((a:any)=>a.key===t.analysisId)?.revision
   if(analyzed!==sha)throw Error('Sonar analysis revision mismatch')
   if(log.analyses[0]?.key!==t.analysisId)throw Error('Analysis superseded')
   const gate=await api('qualitygates/project_status?projectKey='+key)
   const issues=await api('issues/search?components='+key+'&resolved=false&ps=100')
   if((await api('project_analyses/search?project='+key+'&ps=1')).analyses[0]?.key!==t.analysisId)throw Error('Analysis superseded')
   return {gate:String(gate.projectStatus.status),analyzed:String(analyzed),task,analysis:t.analysisId,url:host+'/dashboard?id='+key,conditions:gate.projectStatus.conditions,issues:issues.issues.map((i:any)=>({rule:i.rule,line:i.line,message:i.message,severity:i.severity,type:i.type})),total:issues.total}
  }
  if(t.status!=='PENDING'&&t.status!=='IN_PROGRESS')throw Error('Analysis '+t.status)
  await delay(1500)
 }
 throw Error('Quality gate timed out')
}
