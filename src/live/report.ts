const escape=(v:unknown)=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export function render(r:any){
 const a=r.attempts.at(-1),g=a?.evaluation.sonar
 const cards=[['Historical tests',r.history.after.count],['Failing on target',r.investigation.checks.failures.length],['Current HEAD',r.investigation.head.pass?'Pass':'Failed'],['SonarQube',g?.gate??'No scan']]
 return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Antibody · Incident review</title>
 <style>body{font:16px/1.6 system-ui;background:#0b1822;color:#eaf3f4;max-width:950px;margin:7vh auto;padding:3vw}header,a,b{color:#79e0c6}header{letter-spacing:.13em}h1{font-size:clamp(26px,5vw,50px);line-height:1.2}article{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}section{padding:20px;background:#132b39;border-radius:12px}strong{display:block;font-size:28px}pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#acc6d0}a{margin-right:18px}</style>
 <header>ANTIBODY / GIT REPLAY</header><h1>${escape(r.state.replaceAll('_',' '))}</h1><p>${escape(r.history.contract)}</p>
 <article>${cards.map(([k,v])=>'<section>'+k+'<strong>'+escape(v)+'</strong></section>').join('')}</article>
 <h2>Evidence</h2><pre>Target  ${escape(r.config.target)}\nHEAD    ${escape(r.investigation.current)}\nFixed   ${escape(r.config.fixed)}</pre>
 <p>${escape(r.investigation.checks.failures.join(' · ')||'No matching failure on the target.')}</p>
 <p>Current native suite: ${r.investigation.native ? (r.investigation.native.pass?'passed':'failed')+' ('+r.investigation.native.count+' tests)' : 'not recorded'}. The HEAD card uses the older frozen suite.</p>
 ${r.attempts.map((x:any)=>x.proposal.failed?'<section>Attempt '+x.n+' · generation failed, no patch promoted</section>':'<section>Attempt '+x.n+' · '+(x.evaluation.accepted?'passed':'held')+'<pre>'+escape(x.proposal.sha)+'</pre><a href="attempt'+x.n+'/validation/result.tap">Tests</a><a href="attempt'+x.n+'/repair.patch">Inspect patch</a></section>').join('')}
 <p>${g?'Gate conditions returned: '+g.conditions.length+'. Open findings: '+g.total+'. A first scan may lack new-code comparisons.':''}</p>
 <p>${g?'<a href="'+escape(g.url)+'">Local SonarQube</a>':''}<a href="report.json">Evidence JSON</a><a href="events.jsonl">Timeline</a></p>
 <p>Historical replay on isolated source snapshots. No changes applied. A passing result covers only the selected test file and scanned source.</p></html>`
}
