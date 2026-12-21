import {readdirSync,lstatSync,readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {generate} from '../src/continuous/witness.ts'
import {git,hash,json,read,revision} from '../src/live/tools.ts'
import {scan} from '../src/live/sonar.ts'
const jobs=resolve('runs/continuous/active/jobs')
const entry=readdirSync(jobs,{withFileTypes:true}).find(e=>e.isDirectory()&&/^[a-f0-9]{20}$/.test(e.name)&&join(jobs,e.name,'proposal.json')===resolve(process.argv[2]))
if(!entry)throw Error('Unknown job')
const work=join(jobs,entry.name)
const path=join(work,'proposal.json')
if(!lstatSync(path).isFile())throw Error('Invalid proposal')
const t=JSON.parse(readFileSync(path,'utf8'))
if(!/^[a-z-]+$/.test(t.repo)||t.file!=='index.js'||t.test!=='test.js'||!/^[0-9a-f]{40}$/.test(t.sha))throw Error('Unsupported job')
const root='runs/targets/'+t.repo
const tests=git(root,'show',t.sha+':test.js')
const source=git(root,'show',t.sha+':index.js')
if(process.argv[3]!=='scan'){
 process.loadEnvFile('.env')
 generate(t.file,source,tests,JSON.stringify(t.mutant).slice(0,480),work)
}else{
 const after=tests+'\n'+read(join(work,'witness.js'))
 const project=join(work,'project')
 mkdirSync(project,{recursive:true})
 const commit=msg=>git(project,'-c','user.name=Antibody','-c','user.email=bot@example.invalid','commit','-qm',msg)
 if(!existsSync(join(project,'.git'))){
  git(project,'init','-q','--initial-branch=main')
  writeFileSync(join(project,t.file),source)
  writeFileSync(join(project,t.test),tests)
  git(project,'add','index.js','test.js')
  commit('Pinned baseline')
  writeFileSync(join(project,t.test),after)
  git(project,'add','test.js')
  commit('Add a regression assertion')
 }
 const sha=revision(project,'HEAD')
 if(git(project,'show','HEAD:test.js')!==after||git(project,'show','HEAD:index.js')!==source||git(project,'diff','--name-only','HEAD^','HEAD').trim()!=='test.js')throw Error('Unexpected patch')
 const sonar=await scan(project,'antibody-test-'+hash(work).slice(0,14),sha)
 const accepted=sonar.gate==='OK'&&sonar.analyzed===sha&&sonar.total===sonar.issues.length&&!sonar.issues.some(i=>['BLOCKER','CRITICAL'].includes(i.severity))
 if(accepted)writeFileSync(join(work,'review.patch'),git(project,'diff','--binary','HEAD^','HEAD'))
 json(join(work,'gate.json'),{sha,gate:sonar.gate,analyzed:sonar.analyzed,accepted})
}
