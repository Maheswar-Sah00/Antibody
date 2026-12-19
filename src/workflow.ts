import {AgentWorkflowRunner,OmegaRuntime,type AgentWorkflow,type AgentWorkflowCheckpoint} from '@future-agi/omega-core'
import {writeFileSync,readFileSync,existsSync,renameSync,appendFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import * as f from '../fixtures/exports.ts'
import {classify,probe} from './verify.ts'

function history(){
  if(classify(f.before)!=='reproduced'||classify(f.after)!=='clean') throw Error('Historical pair did not reproduce')
  return {parent:probe(f.before),fixed:probe(f.after)}
}
function investigate(){
  return {json:classify(f.jsonExport),preview:classify(f.preview),backup:'excluded: always exports all rows'}
}
function repair(){
  return {shortcut:classify(f.shortcut),proposed:classify(f.proposed),checks:probe(f.proposed),publish:false,gate:'not scanned'}
}
const tasks={history,investigate,repair}
const ids=Object.keys(tasks) as (keyof typeof tasks)[]
const workflow:AgentWorkflow={
 id:'antibody-fixture',name:'Export regression',entryNodeIds:['start'],outputNodeId:'end',
 nodes:[{id:'start',kind:'input'},...ids.map(id=>({id,kind:'tool' as const,config:{tool:id}})),{id:'end',kind:'output'}],
 edges:[...ids,'end'].map((target,i)=>({id:'e'+i,source:['start',...ids][i],target}))
}
export async function shift(dir:string,resume=false,stop=false){
 mkdirSync(dir,{recursive:true})
 const file=(name:string)=>join(dir,name)
 const save=(name:string,value:unknown)=>{
   writeFileSync(file(name+'.tmp'),JSON.stringify(value,null,2))
   renameSync(file(name+'.tmp'),file(name))
 }
 const read=(name:string)=>JSON.parse(readFileSync(file(name),'utf8'))
 const runtime=new OmegaRuntime()
 for(const id of ids){
   runtime.tools.register({name:id,description:'Fixture '+id,inputSchema:{type:'object',properties:{}},
     execute:async()=>{
       const artifact=id+'.json'
       if(existsSync(file(artifact))) return read(artifact)
       if(id==='repair' && read('investigate.json').json!=='reproduced') throw Error('Missing reproduction')
       const result=tasks[id]()
       save(artifact,result)
       appendFileSync(file('events.jsonl'),JSON.stringify({id,at:new Date(),pid:process.pid})+'\n')
       return result
     }})
 }
 const runner=new AgentWorkflowRunner({runtime,durability:'sync',onCheckpoint:async cp=>{
   save('checkpoint.json',cp)
   if(stop && existsSync(file('history.json'))) process.exit(75)
 }})
 const input={input:{fixture:'exports'}}
 const result=resume?await runner.resume(workflow,input,{checkpoint:read('checkpoint.json') as AgentWorkflowCheckpoint}):await runner.run(workflow,input)
 if(!existsSync(file('repair.json'))) throw Error('Incomplete Omega run: '+JSON.stringify(result).slice(-600))
 const summary={mode:'controlled fixture',history:read('history.json'),investigate:read('investigate.json'),repair:read('repair.json')}
 save('report.json',summary)
 return summary
}
