import {git,revision} from '../src/live/tools.ts'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
const repos=JSON.parse(readFileSync('examples/continuous.json','utf8'))
mkdirSync('runs/targets',{recursive:true})
for (const {repo,owner,sha} of repos){
 if(!/^[a-z-]+$/.test(repo)||!['ramda','date-fns','sindresorhus'].includes(owner)||!/^[a-f0-9]{40}$/.test(sha))throw Error('Bad repository descriptor')
 const dest='runs/targets/'+repo
 if(!existsSync(dest)){
  mkdirSync(dest)
  git(dest,'init','--quiet')
  git(dest,'fetch','--quiet','--no-tags','--depth=120','https://github.com/'+owner+'/'+repo+'.git',sha)
  git(dest,'update-ref','--no-deref','HEAD',sha)
 }
 if(revision(dest,'HEAD')!==sha)throw Error('Existing checkout differs for '+repo+'. Use a fresh project directory.')
 console.log(repo,sha)
}
