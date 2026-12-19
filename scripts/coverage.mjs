import {spawnSync} from 'node:child_process'
import {resolve} from 'node:path'
import {mkdirSync} from 'node:fs'
const coverage=process.argv[2]==='report'?'coverage/v8-live':'coverage/run-'+Date.now()
mkdirSync(coverage,{recursive:true})
function run(args,record=true){
 const env={...process.env}
 if(record)env.NODE_V8_COVERAGE=resolve(coverage)
 const result=spawnSync(process.execPath,args,{stdio:'inherit',env,windowsHide:true})
 if(result.status!==0)process.exit(result.status??1)
}
if(process.argv[2]!=='report'){
 run(['--test','tests/*.test.ts'])
 run(['tests/queue.integration.ts'])
 if(process.argv.includes('--paid'))run(['tests/real.integration.ts'])
}
run(['node_modules/c8/bin/c8.js','report','--all','--src=src','--include=src/**/*.ts','--temp-directory='+coverage,'--reporter=text','--reporter=lcovonly'],false)
