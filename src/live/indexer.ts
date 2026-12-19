import ts from 'typescript'
import {git,revision,snapshot,pathCheck,hash} from './tools.ts'
export function symbols(file:string,source:string){
 const unit=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true)
 const features=new Set<string>()
 function walk(n:ts.Node){
  if(ts.isIdentifier(n)&&n.text.length>=4)features.add(n.text)
  if(ts.isStringLiteral(n)&&n.text.length>=4&&n.text.length<55)features.add(n.text)
  ts.forEachChild(n,walk)
 }
 walk(unit)
 return features
}
export function related(repo:string,fix:string,target:string,file:string){
 const before=revision(repo,fix+'^')
 const patch=git(repo,'diff','--no-ext-diff','--no-textconv','-U0',before,fix,'--',file)
 const changed=patch.split('\n').filter(l=>/^[+-][^+-]/.test(l)).map(l=>l.slice(1)).join('\n')
 const terms=symbols(file,changed)
 const tracked=git(repo,'ls-tree','-r','--name-only',target).split('\n').filter(x=>/\.(js|ts|mjs)$/.test(x)&&!/(test|fixture|vendor|node_modules|\.d\.ts|\.min\.)/i.test(x))
 const ranked=[]
 let inspected=0
 for(const name of tracked.slice(0,80)){
  if(name===file)continue
  try{
   const text=snapshot(repo,target,pathCheck(name))
   inspected++
   const found=symbols(name,text)
   const shared=[...terms].filter(t=>found.has(t))
   if(shared.length>=2)ranked.push({file:name,shared,score:shared.length,hash:hash(text),status:'Needs independent contract confirmation'})
  }catch{continue}
 }
 return {terms:[...terms],files:tracked.length,inspected,ranked:ranked.sort((a,b)=>b.score-a.score).slice(0,5)}
}
