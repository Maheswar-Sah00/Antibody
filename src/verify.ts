import {isDeepStrictEqual} from 'node:util'
import type {Exporter} from '../fixtures/exports.ts'

export function probe(fn: Exporter) {
  return [[], [2], undefined].map((input,i)=>{
    const all=[1,2,3]
    const expected=[...(input ?? all)]
    const actual=fn(all,input)
    return {case:['Empty selection','One row','No filter'][i],expected,actual,pass:isDeepStrictEqual(actual,expected)}
  })
}

export function classify(fn:Exporter) {
  const checks=probe(fn)
  const repeat=probe(fn)
  if(!isDeepStrictEqual(checks,repeat)) return 'unstable'
  if(!checks.slice(1).every(c=>c.pass)) return 'control failed'
  return checks[0].pass?'clean':'reproduced'
}

export function eligible(input:{tests:boolean; frozen:boolean; approved:boolean; sha:string; analyzed:string; gate:string}){
  return input.tests && input.frozen && input.approved && /^[a-f0-9]{40}$/.test(input.sha)
    && input.sha===input.analyzed && input.gate==='OK'
}
