import {readdirSync,existsSync,readFileSync,writeFileSync,statSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
const load=f=>JSON.parse(readFileSync(f,'utf8'))
const safe=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const root='runs'
mkdirSync(root,{recursive:true})
const runs=[]
const gates=[]
for(const id of readdirSync(root)){
 if(!/^(self-)?[0-9a-f-]{36}$/.test(id))continue
 const f=name=>join(root,id,name)
 if(existsSync(f('sonar.json')))gates.push({...load(f('sonar.json')),time:statSync(f('sonar.json')).mtimeMs})
 if(!existsSync(f('report.json')))continue
 const data=load(f('report.json'))
 if(!data.config||!data.history?.before||data.id!==id)continue
 if(data.config.repo.replaceAll('\\','/').includes('/antibody-queue-'))continue
 const events=readFileSync(f('events.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x))
 runs.push({...data,date:events.at(-1).at,reviewed:existsSync(f('rechecked.json'))})
}
runs.sort((a,b)=>b.date.localeCompare(a.date))
const latest=gates.sort((a,b)=>b.time-a.time)[0]
const coverage=latest?.conditions?.find(x=>x.metricKey==='new_coverage')?.actualValue
const repairs=runs.filter(x=>x.state==='REVIEW_READY')
const current=runs.filter(x=>x.config.target===x.investigation.current)
const cards=runs.map(r=>{
 const a=r.attempts.at(-1)
 const evaln=a?.evaluation
 const scope=r.config.target===r.investigation.current?'HEAD check':'Historical replay'
 return `<article data-state="${r.state==='REVIEW_READY'?'patch':'check'}"><div class="row"><label>${scope} · ${safe(r.config.fixed.slice(0,8))}</label><b>${safe(r.state.replaceAll('_',' '))}</b></div>
 <h2>${safe(r.history.contract.split('\n')[0])}</h2>
 <p>${r.history.before.failures.length} original failures · ${r.history.after.count} upstream tests · ${r.attempts.length} repair attempts</p>
 <p>${evaln?.sonar?'Local gate '+safe(evaln.sonar.gate)+' · '+evaln.sonar.total+' open findings'+(r.reviewed?' · patch rechecked':''):'No candidate scanned'}</p>
 <a href="${r.id}/report.html">View evidence →</a> ${a?.proposal?.sha?'<a href="'+r.id+'/attempt'+Number(a.n)+'/repair.patch">Inspect diff</a>':''}</article>`
}).join('')
const doc=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Antibody · Morning report</title>
<style>*{box-sizing:border-box}body{background:#09151e;color:#e6f1f3;font:16px/1.55 system-ui;margin:0 auto;padding:5vw;max-width:1140px}header,.row,nav{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap}header{font-weight:800;letter-spacing:.18em}label,header,button{font-size:12px;text-transform:uppercase;letter-spacing:.09em}label,p{color:#abbdc9}h1{font-size:clamp(32px,5vw,57px);letter-spacing:-.04em;margin-bottom:.3em;line-height:1.12}h2{font-weight:600;font-size:21px}a,b,header{color:#76ebc4}a{font-size:14px;margin-right:16px}article,section{background:#112634;padding:24px;border-radius:14px;border:1px solid #223846}article{margin-bottom:14px}aside{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin:30px 0}strong{font-size:32px;display:block}button{color:#adbfcc;border:1px solid #274050;border-radius:30px;background:transparent;padding:9px 14px;cursor:pointer}button.active{color:#092021;background:#76ebc4}nav{justify-content:start;margin:20px 0}footer{margin-top:34px;color:#a1b6c2;font-size:14px}</style>
<header>◉ Antibody <a href="http://127.0.0.1:19000/dashboard?id=antibody-local-engine">Local SonarQube ↗</a></header>
<h1>Morning report</h1><p>Git investigations · Review only</p>
${latest?'<p>Antibody local quality gate · <b>'+safe(latest.gate)+'</b> · New-code coverage '+safe(coverage??'unavailable')+(coverage?'%':'')+' · Open findings '+safe(latest.total)+'</p>':''}
<aside><section><label>Investigations</label><strong>${runs.length}</strong></section><section><label>Verified patches</label><strong>${repairs.length}</strong></section><section><label>HEAD checks</label><strong>${current.length}</strong></section><section><label>Applied changes</label><strong>0</strong></section></aside>
<nav><button class="active" data-show="all">All runs</button><button data-show="patch">Review patches</button><button data-show="check">Other checks</button></nav>
${cards}<footer>Historical repairs reproduce previously fixed failures. A clean history check only applies to the selected assertions. Candidate scans cover one source file. No changes have been pushed.</footer>
<script>for(const btn of document.querySelectorAll('button'))btn.onclick=()=>{for(const b of document.querySelectorAll('button'))b.classList.toggle('active',btn===b);for(const row of document.querySelectorAll('article'))row.hidden=btn.dataset.show!=='all'&&row.dataset.state!==btn.dataset.show}</script></html>`
writeFileSync('runs/index.html',doc)
console.log('runs/index.html',runs.length,'runs',repairs.length,'verified patches')
