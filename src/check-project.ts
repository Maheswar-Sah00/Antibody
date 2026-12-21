import {readdirSync,realpathSync,statSync,lstatSync,existsSync,mkdirSync,readFileSync} from 'node:fs'
import {resolve,join,parse} from 'node:path'
import {fileURLToPath} from 'node:url'
import {git,revision,json} from './live/tools.ts'
import {mutations,applyMutation} from './continuous/mutations.ts'
import {runTrial,type Trial} from './continuous/probe.ts'
import {shift,type Handler} from './continuous/engine.ts'

type Outcome={line:number,kind:string,status:string}
export function summarize(records:Outcome[]){
 const counts:Record<string,number>={}
 const leads=[]
 for(const {status,line,kind} of records){
  counts[status]=(counts[status]??0)+1
  if(status==='SURVIVED')leads.push({line,kind})
 }
 return {counts,leads}
}

async function check(repo:string,smoke:boolean){
 const sha=revision(repo,'HEAD')
 const file='index.js',test='test.js'
 const treeInfo=git(repo,'ls-tree',sha,'--',file,test).trim().split('\n')
 if(treeInfo.length!==2||treeInfo.some(line=>!/^100(?:644|755) blob /.test(line)))throw Error('Expected two regular tracked files: index.js and test.js')
 const source=git(repo,'show',sha+':'+file)
 const tests=git(repo,'show',sha+':'+test)
 const runner=/from ['"]ava['"]/.test(tests)?'ava':'esm'
 const root=resolve('runs/project',sha)
 mkdirSync(root,{recursive:true})
 const tree=join(root,'tree.tar')
 if(!existsSync(tree))git(repo,'archive','--format=tar','-o',tree,sha,'--',file,test)
 const trial:Trial={tree,file,test,runner,zone:'UTC'}
 const planned=mutations(file,source)
 if(!planned.length)throw Error('No supported mutation sites in index.js')
 const jobs=planned.slice(0,smoke?3:planned.length).map(m=>({id:m.id,repo:'project',kind:m.kind,payload:m}))
 const load=(path:string)=>JSON.parse(readFileSync(path,'utf8'))
 const base=join(root,'original.json')
 const original=existsSync(base)?load(base):await runTrial(trial)
 if(original.status!=='pass')throw Error('Original suite did not pass. Check the image and self-contained module requirements. '+original.detail)
 json(base,original)
 const handlers:Record<string,Handler>={
  baseline:async()=>({sha,count:original.count}),
  mutation:async j=>runTrial(trial,applyMutation(source,j.payload)),
  skeptic:async(j,p)=>{
   const a=p.mutation
   if(a.count!==original.count)return {status:'INCONCLUSIVE'}
   if(a.status==='assertion'&&a.failures.length)return {status:'KILLED'}
   if(a.status!=='pass')return {status:'INCONCLUSIVE'}
   const b=await runTrial(trial,applyMutation(source,j.payload))
   return {status:b.status==='pass'&&b.count===a.count?'SURVIVED':'UNSTABLE'}
  },
  report:async(j,p)=>({status:p.skeptic.status,line:j.payload.line,kind:j.kind})
 }
 await shift(root,jobs,handlers,8*3600000,2)
 const records=jobs.map(j=>join(root,'jobs',j.id,'stage-report.json')).filter(p=>existsSync(p)).map(load)
 const summary=summarize(records)
 const evidence=jobs.flatMap(({id,payload:m})=>{
  const path=join(root,'jobs',id,'stage-report.json')
  if(!existsSync(path)||load(path).status!=='SURVIVED')return []
  return [{id,line:m.line,kind:m.kind,offset:m.pos,from:m.from.slice(0,100),to:m.to.slice(0,100)}]
 })
 const result={sha,planned:jobs.length,completed:records.length,tests:original.count,...summary,leads:evidence}
 json(join(root,smoke?'sample.json':'summary.json'),result)
 console.log(JSON.stringify(result,null,2))
 if(records.length!==jobs.length)process.exitCode=1
}
export function selectProject(input:string, approved:string[]){
 const selected=approved.find(path=>resolve(path)===resolve(input))
 if(!selected)throw Error('List this trusted checkout in projects.local.json first')
 return resolve(selected)
}
function projects():string[]{
 const root=resolve('runs/targets')
 const dirs=existsSync(root)?readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>join(root,d.name)):[]
 const extra=existsSync('projects.local.json')?JSON.parse(readFileSync('projects.local.json','utf8')):[]
 if(!Array.isArray(extra)||!extra.every(p=>typeof p==='string'&&p.trim()))throw Error('Expected a JSON array of checkout paths')
 return dirs.concat(extra)
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(!process.argv[2])throw Error('Usage: npm run inspect -- <local-git-repo> [--smoke]')
 const requested=realpathSync.native(selectProject(process.argv[2],projects()))
 if(requested===parse(requested).root||!statSync(requested).isDirectory())throw Error('Select a project directory')
 const metadata=lstatSync(join(requested,'.git'),{throwIfNoEntry:false})
 if(!metadata||!(metadata.isFile()||metadata.isDirectory()))throw Error('Select a Git working tree root')
 await check(requested,process.argv.includes('--smoke'))
}
