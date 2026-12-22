const $=s=>document.querySelector(s)
function route(){
 const id=location.hash.slice(1)
 const page=document.getElementById(id)?.tagName==='SECTION'?id:'home'
 document.querySelectorAll('section').forEach(el=>el.classList.toggle('on',el.id===page))
 document.querySelectorAll('nav a').forEach(el=>el.toggleAttribute('aria-current',el.hash==='#'+page))
 scrollTo(0,0)
}
window.onhashchange=route
route()
let page=0,rows
const labels={KILLED:'Detected',SURVIVED:'Survived',REVIEW_READY:'Historical repair',REPRODUCED:'Needs assertion review',NOT_REPRODUCED:'Did not recur',UNSUPPORTED_OR_UNPROVEN:'Unsupported or unproven'}
function selectRun(key){
 rows=runs[key].rows
 $('#evidence').hidden=key!=='hosted'
 document.querySelectorAll('#switch button').forEach(b=>b.classList.toggle('blue',b.textContent===key))
 $('#period').textContent=runs[key].title
 $('#note').textContent=runs[key].note
 $('#s').replaceChildren(new Option('All outcomes',''))
 for(const name of new Set(rows.map(r=>r[2])))$('#s').add(new Option(labels[name]||name.replaceAll('_',' '),name))
 $('#stats').innerHTML=[['Checks',rows.length,'sky'],['Detected',rows.filter(r=>r[2]==='KILLED').length,'good'],['Survived',rows.filter(r=>r[2]==='SURVIVED').length,'warn']].map(([name,n,cls])=>'<article class="'+cls+'"><strong>'+n.toLocaleString('en-US')+'</strong>'+name+'</article>').join('')
 $('#q').value=''
 render(0)
}
function render(n){
 const q=$('#q').value.trim().toLowerCase(),s=$('#s').value
 const found=rows.filter(([id,repo,status])=>(repo.toLowerCase().includes(q)||id.includes(q))&&(!s||status===s))
 page=n
 $('#result').textContent=found.length+' matches'
 $('tbody').replaceChildren()
 for(const [id,repo,status,tests,line,at] of found.slice(n*10,n*10+10)){
 const tr=$('tbody').insertRow()
 for(const value of [repo,labels[status]||status.replaceAll('_',' '),tests??'—',line??'—',at.slice(11,19)])tr.insertCell().textContent=value
 const d=document.createElement('details'),sm=document.createElement('summary')
 if(id==='1dccdac6fd40eb9b97a3'){
  const a=document.createElement('a')
  a.href='#case'
  a.textContent='Review case →'
  tr.insertCell().append(a)
  continue
 }
 sm.textContent=id.slice(0,6)
 d.append(sm,id+' '+at)
 tr.insertCell().append(d)
 }
 $('#prev').disabled=n===0
 $('#next').disabled=(n+1)*10>=found.length
 $('#num').textContent=found.length?(n+1)+' / '+Math.ceil(found.length/10):'No results'
}
$('#prev').onclick=()=>render(page-1)
$('#next').onclick=()=>render(page+1)
$('#s').onchange=$('#q').oninput=()=>render(0)
if(runs.hosted)for(const key of ['hosted','local']){
 const b=document.createElement('button')
 b.textContent=key
 b.onclick=()=>selectRun(key)
 $('#switch').append(b)
}
selectRun(runs.hosted?'hosted':'local')
function play(el,lines,t){
 clearInterval(el.timer)
 let i=1
 el.textContent=lines[0]
 el.timer=setInterval(()=>{el.textContent+='\n'+lines[i++];if(i===lines.length)clearInterval(el.timer)},t)
}
const build=['14:52:12   Tirion  /  v3-omega','read_slice   src/live/discover.ts','write_file   src/continuous/engine.ts','tsc --noEmit   failed · draft needed review','14:55:42   16 calls · 4 errors · session ended']
function replay(){play($('#trace'),build,1700)}
$('#trace').textContent=build.join('\n')
const stages=['16:38:45   Historian      saved','16:38:49   Investigator   saved','           Process stopped','16:39:06   Restart        checkpoint loaded','16:39:10   Skeptic        complete']
$('#events').textContent=stages.join('\n')
$('#resume').onclick=()=>play($('#events'),stages,1400)
