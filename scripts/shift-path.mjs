import {readdirSync,lstatSync} from 'node:fs'
import {join} from 'node:path'

export function shiftPath(id){
 const root=join('runs','shift-v2')
 if(!lstatSync('runs').isDirectory()||!lstatSync(root).isDirectory())throw Error('Missing local runs directory')
 const entry=readdirSync(root,{withFileTypes:true}).find(d=>d.isDirectory()&&d.name===id&&/^[a-f0-9-]{36}$/.test(d.name))
 if(!entry)throw Error('Unknown shift')
 const dir=join(root,entry.name)
 for(const name of ['status.json','events.jsonl','morning.html']){
  const stat=lstatSync(join(dir,name),{throwIfNoEntry:false})
  if(stat&&(!stat.isFile()||stat.nlink!==1))throw Error('Expected regular local artifacts')
 }
 return dir
}
