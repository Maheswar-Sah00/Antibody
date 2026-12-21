import {createHash} from 'node:crypto'

// Match a historical assertion by observed values. Ignore TAP result numbering,
// process timings, timestamps and call stacks. Missing detail is inconclusive.
export function signature(tap:string):string|null{
 if(typeof tap!=='string')return null
 const lines=tap.replaceAll('\r','').split('\n')
 const records:string[][]=[]
 for(let i=0;i<lines.length;i++){
  const title=lines[i]
  if(!title.startsWith('not ok ')||/#\s*(?:skip|todo)\b/i.test(title))continue
  const name=title.slice(7).trim().replace(/^\d+\b/,'').trim().replace(/^-/,'').split(' #')[0].trim()
  const body:string[]=[]
  for(let j=i+1;j<lines.length;j++){
   const x=lines[j]
   if(x.trim()==='...'||/^\S/.test(x))break
   body.push(x)
  }
  if(!name||!body.some(l=>l.includes('ERR_ASSERTION')||l.includes('AssertionError')))return null
  const field=(key:string)=>{
   const p=body.findIndex(l=>l.trimStart().startsWith(key+':'))
   if(p<0)return null
   const head=body[p].trimStart()
   const indent=body[p].length-head.length
   const parts=[head.slice(key.length+1).trim()]
   for(const line of body.slice(p+1)){
    if(!line.trim())continue
    if(line.length-line.trimStart().length<=indent)break
    parts.push(line.slice(indent+1))
   }
   return parts.join('\n')
  }
  const details=field('details')
  const actual=field('actual'),expected=field('expected')
  const op=field('operator')??field('assertion')??''
  if(details&&details.includes('Difference (- actual, + expected)'))records.push([name,op,details])
  else if(actual!==null&&expected!==null&&(actual||expected))records.push([name,op,actual,expected])
  else return null
 }
 return records.length?createHash('sha256').update(JSON.stringify(records)).digest('hex'):null
}
