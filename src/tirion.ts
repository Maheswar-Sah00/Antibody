import {spawnSync} from 'node:child_process'
import {resolve,join} from 'node:path'
import {existsSync,copyFileSync,mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
if(existsSync('.env')) process.loadEnvFile('.env')
if(!process.env.ANTHROPIC_API_KEY) throw Error('Missing ANTHROPIC_API_KEY')
const exe=join(process.env.LOCALAPPDATA??'','Programs','tirion','tirion.exe')
const dir=mkdtempSync(join(tmpdir(),'antibody-'))
copyFileSync('fixtures/exports.ts',join(dir,'exports.ts'))
const task='Only inspect exports.ts, a toy fixture. Create check.ts using node:assert/strict and named imports from ./exports.ts to check before, after and jsonExport with explicit empty selections. Assert current behavior. Do not run commands.'
const env:NodeJS.ProcessEnv={TIRION_SETTINGS_PATH:resolve('tirion.toml')}
for(const key of ['PATH','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemRoot','COMSPEC','ANTHROPIC_API_KEY'])env[key]=process.env[key]
const p=spawnSync(existsSync(exe)?exe:'tirion',['--build-provider-profile','anthropic','--build-base-model','claude-haiku-4-5','--access','workspace','--prompt-permission-mode','fail-on-ask','--format','result-json','--prompt',task],{cwd:dir,env,encoding:'utf8',timeout:120000,windowsHide:true})
const safe=(s:string)=>s.replaceAll(process.env.ANTHROPIC_API_KEY!,'[redacted]').replace(/sk-[\w-]+/g,'[redacted]').slice(0,480)
let result
try {result=JSON.parse(p.stdout)} catch {throw Error(safe(p.stderr||p.error?.message||'No JSON from Tirion'))}
const receipt={status:p.status,steps:result.model_steps,tools:result.tools,created:existsSync(join(dir,'check.ts'))}
writeFileSync(join(dir,'receipt.json'),JSON.stringify(receipt))
console.log(dir,receipt)
if(p.status!==0||!receipt.created){console.error(safe(String(result.error||'No check.ts')));process.exitCode=1}
