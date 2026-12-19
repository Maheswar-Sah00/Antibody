import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {shift} from './workflow.ts'
const [cmd,id]=process.argv.slice(2)
if(cmd==='doctor'){
 if(existsSync('.env'))process.loadEnvFile('.env')
 const tirion=join(process.env.LOCALAPPDATA??'','Programs','tirion','tirion.exe')
 for(const [label,exe] of Object.entries({git:'git',docker:'docker',tirion:existsSync(tirion)?tirion:'tirion'})){
   console.log(label,spawnSync(exe,['--version'],{encoding:'utf8'}).stdout?.trim()||'not found')
 }
 for(const k of ['ANTHROPIC_API_KEY','SONAR_TOKEN','SONAR_PROJECT_KEY'])console.log(k,process.env[k]?'present':'missing')
}else if(cmd==='demo'||cmd==='resume'){
 const resume=cmd==='resume'
 const runId=resume?(id??readFileSync('runs/latest','utf8')):randomUUID()
 if(!/^[a-f0-9-]{36}$/.test(runId))throw Error('Invalid run ID')
 const dir=join('runs',runId)
 if(!resume){mkdirSync(dir,{recursive:true});writeFileSync('runs/latest',runId)}
 if(existsSync(join(dir,'report.json')))throw Error('Run already complete')
 console.log('Run',runId)
 const data=await shift(dir,resume,process.argv.includes('--stop-after-history'))
 const rows=data.repair.checks.map((c:{case:string;expected:number[];actual:number[];pass:boolean})=>
 '<tr><td>'+c.case+'</td><td>'+JSON.stringify(c.expected)+'</td><td>'+JSON.stringify(c.actual)+'</td><td>'+(c.pass?'Pass':'Fail')+'</td></tr>').join('')
 const page=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Antibody · Morning report</title>
 <style>body{background:#0b1721;color:#eef3f7;font:17px/1.55 system-ui;max-width:790px;margin:6vh auto;padding:5vw}header,b,a{color:#71e3c1}header{letter-spacing:.15em;font-size:13px}h1{font-size:clamp(30px,5vw,52px);line-height:1.1}section{background:#142736;border-radius:14px;padding:24px;margin:30px 0}table{width:100%;text-align:left}td,th{padding:10px 0;border-bottom:1px solid #304455}footer{color:#aec0ce;font-size:14px;overflow-wrap:anywhere}</style>
 <header>ANTIBODY / CONTROLLED FIXTURE</header><h1>Empty selection exported every row</h1>
 <p>Historical CSV test reproduced the defect and passed after the fix. JSON export: <b>${data.investigate.json}</b>. Preview: ${data.investigate.preview}. Full backup intentionally excluded.</p>
 <section><b>Proposed JSON change · ${data.repair.proposed}</b><p>Always-empty shortcut: ${data.repair.shortcut}.</p>
 <table><tr><th>Control</th><th>Expected</th><th>Observed</th><th>Result</th></tr>${rows}</table></section>
 <p>Publication blocked · SonarQube has not analyzed this candidate.</p><footer>Omega run ${runId} · <a href="report.json">Evidence</a> · <a href="events.jsonl">Events</a></footer></html>`
 writeFileSync(join(dir,'report.html'),page)
 writeFileSync('runs/report.html',page.replaceAll('href="','href="'+runId+'/'))
 console.log('Open runs/report.html')
}else console.log('Usage: npm run demo | npm run resume | npm run doctor')
