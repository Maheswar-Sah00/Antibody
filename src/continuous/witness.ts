import {normalizeWitness} from './normalize.ts'
import {existsSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {cleanEnv,command,json,hash} from '../live/tools.ts'

const UNSAFE=/\b(import|require|eval|process|Function)\s*[\w.(]|\.readFile|\.writeFile|\.unlink|fetch\s*\(|http\.|https\.|fs\.|child_process|\.only\b|\.skip\b|setTimeout|setInterval/

function rejectUnsafe(code:string):void{
 if(UNSAFE.test(code))throw Error('Generated witness contains unsafe content')
 // also reject dynamic Function constructor
 if(/new\s+Function\b/.test(code))throw Error('Generated witness contains unsafe content')
}

export function generate(file:string,source:string,tests:string,change:string,dir:string):string{
 mkdirSync(dir,{recursive:true})

 const lockPath=join(dir,'model.lock')
 const receiptPath=join(dir,'receipt.json')
 const witnessPath=join(dir,'witness.js')

 // Resume: if witness already exists and completed, return it
 if(existsSync(witnessPath)&&existsSync(receiptPath)){
  return readFileSync(witnessPath,'utf8')
 }

 // Fail closed if lock or receipt already exist without a witness
 if(existsSync(lockPath)||existsSync(receiptPath)){
  throw Error('Partial run detected: lock or receipt exists without completed witness')
 }

 // Acquire lock
 writeFileSync(lockPath,String(process.pid),{flag:'wx'})

 const workspace=mkdtempSync(join(tmpdir(),'antibody-witness-'))

 // Write the seed file that the model will append to
 const seedContent='// append a single test here\n'
 writeFileSync(join(workspace,'witness.js'),seedContent)

 const exe=join(process.env.LOCALAPPDATA??'','Programs','tirion','tirion.exe')
 const env=cleanEnv()
 env.ANTHROPIC_API_KEY=process.env.ANTHROPIC_API_KEY
 if(!env.ANTHROPIC_API_KEY)throw Error('Missing Anthropic key')
 env.TIRION_SETTINGS_PATH=resolve('tirion.toml')

 const srcSnippet=source.slice(0,3500)
 const testsSnippet=tests.slice(0,3500)

 const task=[
  'You are writing a JavaScript unit test to expose a mutant bug.',
  'The file witness.js currently contains only: // append a single test here',
  'Append exactly ONE functional boundary test after that comment.',
  'Rules:',
  '- No import statements, no require, no setup or teardown',
  '- Use the same test framework as the existing tests (node:test with assert from node:assert/strict)',
  '- Only call public APIs exported by the module under test',
  '- Do not read source code, do not check for mutations, do not shell out',
  '- No process, eval, Function, file IO, network IO, dynamic imports',
  '- No .skip, .only, timeouts, or skips',
  '- The test must assert a specific functional boundary that the mutant breaks',
  '',
  'Mutant description: '+change,
  '',
  'Source module ('+file+'):',
  '```',
  srcSnippet,
  '```',
  '',
  'Existing tests:',
  '```',
  testsSnippet,
  '```',
  '',
  'Append ONE test to witness.js only. Read witness.js once, append once, finish immediately.',
  'Do not edit any other file. Do not run shell commands.',
 ].join('\n')

 const p=command(
  existsSync(exe)?exe:'tirion',
  ['--build-provider-profile','anthropic','--build-base-model','claude-sonnet-4-6',
   '--access','workspace','--prompt-permission-mode','fail-on-ask',
   '--format','result-json','--prompt',task],
  workspace,
  env,
  180000
 )

 let r:any
 try{r=JSON.parse(p.stdout)}catch{throw Error('Tirion returned no structured result')}

 // Save receipt (metadata only, never witness content)
 const usage=r.usage??{}
 const cost=usage.estimated_cost??usage.cost??undefined
 json(receiptPath,{
  status:p.status,
  steps:r.model_steps,
  tools:r.tools,
  usage,
  estimatedCost:cost,
  promptDigest:hash(task),
  error:r.error
   ?String(r.error)
    .replaceAll(env.ANTHROPIC_API_KEY??'','[private]')
    .replace(/sk-[\w-]+/g,'[private]')
    .slice(0,220)
   :undefined
 })

 if(p.status!==0)throw Error('Tirion failed generating witness. Check receipt for details.')

 // Verify no symlinks
 const wsEntries=readdirSync(workspace,{recursive:true})
 for(const entry of wsEntries){
  const ep=join(workspace,String(entry))
  if(lstatSync(ep).isSymbolicLink())throw Error('Unexpected symlink in witness workspace')
 }

 const witnessFile=join(workspace,'witness.js')
 if(!existsSync(witnessFile)||!lstatSync(witnessFile).isFile())throw Error('witness.js not found after generation')

 const generated=readFileSync(witnessFile,'utf8')

 // Must be an append (starts with the seed comment)
 if(!generated.startsWith(seedContent.trim())&&!generated.startsWith('//')){
  throw Error('Generated witness does not start with expected comment')
 }

 // Extract the appended portion (after the seed line)
 const seedLine=seedContent.trim()
 const afterSeed=generated.includes(seedLine)
  ?generated.slice(generated.indexOf(seedLine)+seedLine.length).trimStart()
  :generated

 if(!afterSeed||afterSeed.trim().length===0)throw Error('No test was appended to witness.js')

 // Security checks on the appended snippet
 const snippet=normalizeWitness(afterSeed,tests)
 rejectUnsafe(snippet)

 // Exclude credentials
 const apiKey=env.ANTHROPIC_API_KEY??''
 if(apiKey&&generated.includes(apiKey))throw Error('Generated witness contains credential')

 // Store only the validated test body
 writeFileSync(witnessPath+'.tmp',snippet)
 renameSync(witnessPath+'.tmp',witnessPath)

 return snippet
}
