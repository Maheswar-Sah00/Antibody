import {mkdirSync,readdirSync,copyFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {git,revision,json} from './tools.ts'
import {scan} from './sonar.ts'
import {randomUUID} from 'node:crypto'
const out=resolve('runs','self-'+randomUUID())
const folder=join(out,'project')
mkdirSync(folder,{recursive:true})
if(!existsSync('coverage/lcov.info'))throw Error('Run coverage before scanning Antibody')
const lcov=readFileSync('coverage/lcov.info','utf8').replace(/^SF:.+$/gm,s=>s.replaceAll('\\','/'))
if(!lcov.includes('SF:src/live/main.ts'))throw Error('Missing coverage for live workflow')
writeFileSync(join(folder,'lcov.info'),lcov)
writeFileSync(join(folder,'sonar-project.properties'),'sonar.javascript.lcov.reportPaths=lcov.info\nsonar.inclusions=src/**/*.ts\n')
for(const entry of readdirSync('src',{recursive:true,withFileTypes:true})){
 if(!entry.isFile()||!entry.name.endsWith('.ts'))continue
 const name=join(entry.parentPath,entry.name)
 const to=join(folder,name)
 mkdirSync(join(to,'..'),{recursive:true})
 copyFileSync(name,to)
}
git(folder,'init','--quiet','--initial-branch=main')
git(folder,'add','src')
git(folder,'-c','user.email=local@antibody.invalid','-c','user.name=Antibody','commit','--quiet','-m','Snapshot Antibody application sources')
const sha=revision(folder,'HEAD')
console.log(out,sha)
const result=await scan(folder,'antibody-local-engine',sha)
json(join(out,'sonar.json'),result)
console.log(result.gate==='OK'?'Gate passed':'Gate blocked','open issues:',Number(result.total))
if(result.gate!=='OK')process.exitCode=1
