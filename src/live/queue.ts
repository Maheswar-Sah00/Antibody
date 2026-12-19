import {existsSync,mkdirSync,writeFileSync,renameSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {git,hash,revision,json,read} from './tools.ts'
const [folder,seconds='0',maxPairs='3']=process.argv.slice(2)
const duration=Number(seconds),limit=Number(maxPairs)
if(!folder||!Number.isInteger(duration)||duration<0||duration>86400||!Number.isInteger(limit)||limit<1||limit>20)throw Error('queue <repo> [seconds 0..86400] [pairs 1..20]')
const repo=resolve(folder)
const stop=Date.now()+duration*1000
const memory=resolve('runs','memory',hash(repo).slice(0,16))
mkdirSync(memory,{recursive:true})
const ledger=join(memory,'incidents.json')
const state:Record<string,{id:string;state:string;commit:string;head:string;at:string}>=existsSync(ledger)?JSON.parse(read(ledger)):{}
const save=()=>{
 json(ledger+'.tmp',state)
 renameSync(ledger+'.tmp',ledger)
 const rows=Object.values(state).reverse().map(x=>'<tr><td>'+x.commit.slice(0,10)+'</td><td>'+x.head.slice(0,10)+'</td><td>'+x.state+'</td><td>'+(x.state==='INCOMPLETE'?x.id:'<a href="../../'+x.id+'/report.html">Report</a>')+'</td></tr>')
 writeFileSync(join(memory,'index.html'),'<!doctype html><title>Antibody</title><style>body{background:#10232e;color:white;max-width:900px;margin:6vw auto;font:18px system-ui}td,th{padding:14px;text-align:left}a{color:aquamarine}</style><h1>Antibody · Incident history</h1><table><tr><th>Fix</th><th>Target</th><th>Decision</th><th>Evidence</th></tr>'+rows.join('')+'</table>')
}
let count=0
do{
 const head=revision(repo,'HEAD')
 const commits=git(repo,'log','-40','--format=%H','--no-merges',head,'--','index.js','test.js').trim().split('\n')
 for(const commit of commits){
  if(!commit||count>=limit||(duration&&Date.now()>=stop))break
  const key=head+'-'+commit
  if(state[key])continue
  const names=git(repo,'diff-tree','--no-commit-id','--name-only','-r',commit).split('\n')
  if(!names.includes('index.js')||!names.includes('test.js'))continue
  count++
  const proc=spawnSync(process.execPath,['src/live/main.ts','run',repo,commit,head],{encoding:'utf8',windowsHide:true,timeout:1200000})
  const id=proc.stdout?.match(/Live run ([a-f0-9-]{36})/)?.[1]
  if(!id)throw Error('Could not start live investigation')
  const path=join('runs',id,'report.json')
  const outcome=proc.status===0&&existsSync(path)?JSON.parse(read(path)).state:'INCOMPLETE'
  state[key]={id,state:outcome,head,commit,at:new Date().toISOString()}
  console.log(commit,id,outcome)
  save()
 }
 if(Date.now()>=stop||count>=limit)break
 console.log(new Date().toISOString(),'waiting for local HEAD to change')
 await wait(Math.min(300000,stop-Date.now()))
}while(Date.now()<stop)
save()
console.log(join(memory,'index.html'))
