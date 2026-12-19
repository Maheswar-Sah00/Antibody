import {resolve,join} from 'node:path'
import {writeFileSync} from 'node:fs'
import {read,verifyPatch,snapshot,hash,json,git,revision} from './tools.ts'
import {render} from './report.ts'
import {scan} from './sonar.ts'
const id=process.argv[2]
if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid run ID')
const dir=resolve('runs',id)
const report=JSON.parse(read(join(dir,'report.json')))
if(report.state!=='REVIEW_READY')throw Error('No verified repair')
const {file,repo,target}=report.config
const last=report.attempts.at(-1)
const root=join(dir,'attempt'+last.n)
const project=join(root,'project')
const original=snapshot(repo,target,file)
if(hash(original)!==report.investigation.checks.source)throw Error('Wrong source')
verifyPatch(file,original,join(root,'repair.patch'),last.proposal.source)
if(revision(project,'HEAD')!==last.proposal.sha||hash(snapshot(project,last.proposal.sha,file))!==last.proposal.source||git(project,'diff','--name-only','HEAD').trim())throw Error('Candidate changed')
const result=await scan(project,'antibody-'+id.slice(0,12),last.proposal.sha)
if(result.gate!=='OK'||result.analysis!==last.evaluation.sonar.analysis)throw Error('Gate not confirmed')
console.log('Verified patch and gate',result.analysis)
json(join(dir,'rechecked.json'),{sha:last.proposal.sha,gate:result.gate,at:new Date()})
writeFileSync(join(dir,'report.html'),render(report))
