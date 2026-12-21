const picker=document.querySelector('#file')
const panel=document.querySelector('#review')
function addText(parent,tag,text){
 const el=document.createElement(tag)
 el.textContent=text
 parent.append(el)
 return el
}
function showLead(r,l){
 const d=document.createElement('details')
 d.className='sheet'
 addText(d,'summary','Line '+l.line+'  ·  '+l.kind+'  ·  '+l.from+' → '+l.to)
 const note=['Revision '+r.sha,'index.js · line '+l.line+' · offset '+l.offset,'Original    '+l.from,'Changed     '+l.to,r.tests+' tests passed on both attempts.','Review whether this affects the public behavior before adding a test.'].join('\n')
 addText(d,'pre',note)
 const save=addText(d,'button','Save review note')
 save.className='blue'
 save.onclick=()=>{
  const url=URL.createObjectURL(new Blob([note],{type:'text/plain'}))
  const a=document.createElement('a')
  a.download='review-'+l.id+'.txt'
  a.href=url
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),3000)
  save.textContent='Download requested ✓'
 }
 panel.append(d)
}
function validLead(l){
 return /^[0-9a-f]{16}$/.test(l.id)&&Number.isInteger(l.line)&&Number.isInteger(l.offset)&&[l.from,l.to,l.kind].every(t=>typeof t==='string'&&t.length<=100)
}
picker.onchange=async()=>{
 const file=picker.files[0]
 if(!file)return
 panel.replaceChildren()
 try{
  if(file.size>2000000)throw Error()
  const r=JSON.parse(await file.text())
  if(!/^[0-9a-f]{40}$/.test(r.sha)||![r.planned,r.completed,r.tests].every(Number.isInteger)||!Array.isArray(r.leads)||r.leads.length>3000||!r.leads.every(validLead))throw Error()
  addText(panel,'h2',r.completed+' of '+r.planned+' checks complete')
  addText(panel,'p',r.tests+' baseline tests · '+r.leads.length+' surviving changes · '+(Number.isInteger(r.counts.KILLED)?r.counts.KILLED:0)+' detected')
  for(const l of r.leads)showLead(r,l)
 }catch{panel.textContent='Choose a valid sample.json or summary.json from Antibody (up to 2 MB).'}
}
