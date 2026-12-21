import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {cleanEnv} from '../live/tools.ts'

const execFileAsync=promisify(execFile)

export type Trial={
 tree:string
 file:string
 test:string
 runner:'dates'|'ramda'|'esm'|'ava'
 zone:string
}

export type TrialResult={
 status:'pass'|'assertion'|'invalid'|'timeout'
 count:number
 failures:string[]
 duration:number
 detail:string
}

/** Parse TAP output from mocha-tap, vitest --reporter=tap, node:test, and ava. */
export function parseTap(output:string):{count:number,failures:string[],status:'pass'|'assertion'|'invalid'}{
 const lines=output.split('\n')

 // Collect "not ok" lines
 const notOkLines:string[]=[]
 for(const line of lines){
  if(/^not ok\b/.test(line))notOkLines.push(line)
 }

 // Collect test plan or summary counts
 // node:test style: "# tests N", "# pass N", "# fail N", "# skipped N"
 const testsMatch=output.match(/^# tests (\d+)/m)
 const passMatch=output.match(/^# pass (\d+)/m)
 const failMatch=output.match(/^# fail (\d+)/m)
 // TAP plan: "1..N"
 const planMatch=output.match(/^1\.\.(\d+)/m)

 // Determine total count
 let count=0
 if(testsMatch){
  count=Number(testsMatch[1])
 } else if(planMatch){
  // Count ok/not-ok lines
  let okCount=0
  for(const line of lines){
   if(/^(ok|not ok)\b/.test(line)&&!/# skip/i.test(line)&&!/# todo/i.test(line))okCount++
  }
  count=okCount
 }

 // Determine assertion failures: not-ok lines with assertion evidence
 // Skip: syntax/load errors, infrastructure errors, skipped tests
 const assertionKeywords=/AssertionError|ERR_ASSERTION|assert|expected|actual|Expected|Actual/i
 const errorKeywords=/SyntaxError|ReferenceError|ERR_MODULE_NOT_FOUND|TypeError|timed out|ENOENT|Cannot find/
 const skipPattern=/# skip|# todo/i

 const assertionFailures:string[]=[]
 for(const line of notOkLines){
  if(skipPattern.test(line))continue
  // Extract the name part after "not ok N - "
  const nameMatch=line.match(/^not ok\s+\d+\s+-\s+(.+?)(?:\s+#.*)?$/)
  const name=nameMatch?nameMatch[1].trim():line.replace(/^not ok\s*\d*\s*-?\s*/,'').trim()
  assertionFailures.push(name)
 }

 // Check for assertion evidence in the output
 const hasAssertionEvidence=assertionKeywords.test(output)
 const hasErrorEvidence=errorKeywords.test(output)

 // If no tests ran (count=0) or there are syntax/load errors, it's invalid
 if(count===0&&notOkLines.length===0)return {count:0,failures:[],status:'invalid'}
 if(hasErrorEvidence&&!hasAssertionEvidence)return {count,failures:[],status:'invalid'}

 // Check for pass: node:test style
 if(testsMatch){
  const failCount=failMatch?Number(failMatch[1]):notOkLines.filter(l=>!skipPattern.test(l)).length
  if(failCount===0&&count>0)return {count,failures:[],status:'pass'}
  if(failCount>0&&hasAssertionEvidence&&!hasErrorEvidence)return {count,failures:assertionFailures,status:'assertion'}
  return {count,failures:assertionFailures,status:'invalid'}
 }

 // TAP plan style (vitest, mocha-tap, ava)
 if(planMatch){
  const planned=Number(planMatch[1])
  const realFails=notOkLines.filter(l=>!skipPattern.test(l))
  if(realFails.length===0&&count>0)return {count,failures:[],status:'pass'}
  if(realFails.length>0&&hasAssertionEvidence&&!hasErrorEvidence)return {count,failures:assertionFailures,status:'assertion'}
  return {count:planned,failures:assertionFailures,status:'invalid'}
 }

 // Fallback: ava-style "X passing", "X failing"
 const avaPass=output.match(/(\d+)\s+test[s]?\s+passed/i)
 const avaFail=output.match(/(\d+)\s+test[s]?\s+failed/i)
 if(avaPass||avaFail){
  const passed=avaPass?Number(avaPass[1]):0
  const failed=avaFail?Number(avaFail[1]):0
  count=passed+failed
  if(failed===0&&count>0)return {count,failures:[],status:'pass'}
  if(failed>0&&hasAssertionEvidence&&!hasErrorEvidence)return {count,failures:assertionFailures,status:'assertion'}
 }

 return {count,failures:[],status:'invalid'}
}

/** Sanitize detail: remove absolute paths and truncate. */
function sanitizeDetail(s:string):string{
 // Remove absolute paths (Windows and Unix)
 s=s.replace(/[A-Za-z]:\\[^\s"']+/g,'<path>')
 s=s.replace(/\/(?:home|tmp|work|usr|opt|var)\/[^\s"']*/g,'<path>')
 // Truncate
 return s.slice(0,1200)
}

export async function runTrial(t:Trial,change?:string,extra?:string):Promise<TrialResult>{
 const start=Date.now()
 const containerName='antibody-'+randomBytes(8).toString('hex')
 const env=cleanEnv()
 env['TZ']=t.zone

 // Build docker args
 const args:string[]=[
  'run','--rm',
  '--network','none',
  '--cap-drop','ALL',
  '--read-only',
  '--security-opt','no-new-privileges',
  '--pids-limit','96',
  '--memory','640m',
  '--cpus','1',
  '--user','1000:1000',
  '--name',containerName,'-e','TZ',
  '--tmpfs','/work:uid=1000,gid=1000,size=128m,exec',
  '--tmpfs','/tmp:size=64m,exec',
  '--mount','type=bind,source='+t.tree+',target=/trial/tree.tar,readonly',
 ]

 // If change is defined, write it to a temp file and bind
 let changeTmpFile:string|undefined
 if(change!==undefined){
  const tmpDir=mkdtempSync(join(tmpdir(),'antibody-probe-'))
  changeTmpFile=join(tmpDir,'change')
  writeFileSync(changeTmpFile,change)
  args.push('--mount','type=bind,source='+changeTmpFile+',target=/trial/change,readonly')
 }

 if(extra)args.push('--mount','type=bind,source='+extra+',target=/trial/extra,readonly')
 args.push('antibody-check:v3',t.file,t.test,t.runner)

 let stdout=''
 let stderr=''
 let timedOut=false,failed=false

 try{
  const result=await Promise.race([
   execFileAsync('docker',args,{env,maxBuffer:4*1024*1024}),
   new Promise<never>((_,reject)=>setTimeout(()=>{timedOut=true;reject(new Error('timeout'))},60000).unref())
  ])
  stdout=(result as {stdout:string,stderr:string}).stdout
  stderr=(result as {stdout:string,stderr:string}).stderr
 }catch(err:unknown){
  failed=true
  if(timedOut){
   // Kill the container
   try{
    await execFileAsync('docker',['kill',containerName],{env:cleanEnv()})
   }catch{/* ignore */}
   const duration=Date.now()-start
   return {status:'timeout',count:0,failures:[],duration,detail:'Test run exceeded 60s timeout'}
  }
  // Non-timeout error: may still have partial output
  const e=err as {stdout?:string,stderr?:string,message?:string}
  stdout=e.stdout??''
  stderr=e.stderr??''
 }finally{
  if(changeTmpFile){
   try{unlinkSync(changeTmpFile);rmdirSync(join(changeTmpFile,'..'))}catch{/* ignore */}
  }
 }

 const duration=Date.now()-start
 const combined=stdout+'\n'+stderr

 const parsed=parseTap(stdout||combined)

 // Build a clean detail string from stderr/tail of stdout
 const rawDetail=(stderr||stdout).slice(-800)
 const detail=sanitizeDetail(rawDetail)

 return {
  status:(failed&&parsed.status==='pass'||!failed&&parsed.status==='assertion')?'invalid':parsed.status,
  count:parsed.count,
  failures:parsed.failures,
  duration,
  detail,
 }
}
