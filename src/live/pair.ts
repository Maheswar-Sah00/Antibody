import {join} from 'node:path'
import {existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {probe,ask,hash,json,read,snapshot,verifyPatch,candidate} from './tools.ts'
import {scan} from './sonar.ts'

export async function investigatePair(x:{
	repo:string
	target:string
	sibling:string
	file:string
	test:string
	witness:string
	history:{before:{count:number,failures:string[],signature?:string|null}}
	dir:string
	repair:boolean
}){
	const dirA=join(x.dir,'a')
	const dirB=join(x.dir,'b')
	const resultPath=join(x.dir,'result.json')

	if(existsSync(resultPath)){
		try{
			return JSON.parse(read(resultPath))
		}catch{
			// Fall through to process
		}
	}

	try{
		// Load sibling source code at target revision
		const source=snapshot(x.repo,x.target,x.sibling)

		// Find the exact import line using literal string matching (no dynamic regex)
		const witnessLines=x.witness.split('\n')
		let importLineIndex=-1
		const importLiteral1="'./"+x.file+"'"
		const importLiteral2='"./'+x.file+'"'

		for(let i=0;i<witnessLines.length;i++){
			const line=witnessLines[i]
			if(line.includes(importLiteral1)||line.includes(importLiteral2)){
				if(importLineIndex!==-1){
					return{
						sibling:x.sibling,
						classification:'INCONCLUSIVE',
						checks:[],
						error:'Multiple imports from same file'
					}
				}
				importLineIndex=i
			}
		}

		if(importLineIndex===-1){
			return{
				sibling:x.sibling,
				classification:'INCONCLUSIVE',
				checks:[],
				error:'No import found'
			}
		}

		// Replace exact original import with sibling import using literal string replace
		const mapped=witnessLines.map((line,i)=>{
			if(i===importLineIndex){
				// Replace exact literal - use x.file only here for the original import text
				const replaced=line.replace(importLiteral1,"'./"+x.sibling+"'")
				if(replaced!==line)return replaced
				return line.replace(importLiteral2,'"./'+x.sibling+'"')
			}
			return line
		}).join('\n')

		mkdirSync(x.dir,{recursive:true})

		// One passing control: probe original file with original witness to confirm test harness works
		const dirControl=join(x.dir,'control')
		const controlSource=snapshot(x.repo,x.target,x.file)
		const control=probe(dirControl,x.file,controlSource,x.test,x.witness)
		if(!control.pass){
			return{
				sibling:x.sibling,
				classification:'INCONCLUSIVE',
				checks:[],
				error:'Control probe failed: test harness unreliable'
			}
		}

		// Strict repeat: run probe twice with sibling, fail closed if unstable
		const checkA=probe(dirA,x.sibling,source,x.test,mapped)
		const checkB=probe(dirB,x.sibling,source,x.test,mapped)

		const stable=checkA.pass===checkB.pass&&
			checkA.count===checkB.count&&
			JSON.stringify(checkA.failures)===JSON.stringify(checkB.failures)

		if(!stable){
			return{
				sibling:x.sibling,
				classification:'INCONCLUSIVE',
				checks:[checkA,checkB],
				error:'Unstable probe results - fail closed'
			}
		}

		const checks=[checkA,checkB]

		// Classify result - strict same historical named failures
		let classification='INCONCLUSIVE'

		const historicalFailures=x.history.before.failures
		const historicalCount=x.history.before.count

		if(checkA.pass&&checkA.count===historicalCount){
			classification='CLEAN'
		}else if(
			!checkA.pass&&
			!!checkA.signature&&checkA.signature===checkB.signature&&checkA.signature===x.history.before.signature&&
			checkA.failures.length===historicalFailures.length&&
			checkA.count===historicalCount&&
			checkA.failures.every((f:string)=>historicalFailures.includes(f))&&
			historicalFailures.every((f:string)=>checkA.failures.includes(f))
		){
			// All named failures match exactly
			classification='CONFIRMED'
		}

		const result={
			sibling:x.sibling,
			classification,
			checks
		}

		// If CONFIRMED and repair requested
		if(classification==='CONFIRMED'&&x.repair){
			try{
				const journalPath=join(x.dir,'repair.journal')
				const flags='wx' as unknown as string
				writeFileSync(journalPath,'',{flag:flags})

				const receiptPath=join(x.dir,'ask.receipt.json')
				// Ask for repair using sibling source
				const repaired=await ask(x.sibling,source,mapped,receiptPath)

				// Create candidate patch using sibling
				const projectDir=join(x.dir,'project')
				const sha=candidate(projectDir,x.sibling,source,repaired)

				// Probe the repaired sibling code
				const dirRepair=join(x.dir,'repair-probe')
				const repairCheck=probe(dirRepair,x.sibling,repaired,x.test,mapped)

				if(!repairCheck.pass){
					return{
						...result,
						error:'Repair failed tests'
					}
				}

				if(repairCheck.count!==historicalCount){
					return{
						...result,
						error:'Test count mismatch after repair'
					}
				}

				// Verify patch using sibling
				const patchPath=join(x.dir,'repair.patch')
				verifyPatch(x.sibling,source,patchPath,hash(repaired))

				const scanKey='ab-'+hash(x.dir).slice(0,16)
				const sonarResult=await scan(projectDir,scanKey,sha)

				if(sonarResult.gate!=='OK'){
					return{
						...result,
						error:'Quality gate failed: '+sonarResult.gate
					}
				}

				const totalIssues=sonarResult.total
				const criticalBlockers=(sonarResult.issues as Array<{severity:string}>).filter(i=>i.severity==='BLOCKER'||i.severity==='CRITICAL').length

				if(criticalBlockers>0){
					return{
						...result,
						error:'Blockers or critical issues found: '+criticalBlockers
					}
				}

				if(totalIssues!==sonarResult.issues.length){
					return{
						...result,
						error:'Issue count mismatch'
					}
				}

				return{
					...result,
					repaired:true,
					sha,
					validation:{
						passed:repairCheck.pass,
						count:repairCheck.count,
						hash:hash(repaired)
					},
					sonar:sonarResult
				}
			}catch(e:unknown){
				return{
					...result,
					error:'Repair process failed: '+String(e).slice(0,100)
				}
			}
		}

		json(resultPath,result)
		return result
	}catch(e:unknown){
		return{
			sibling:x.sibling,
			classification:'INCONCLUSIVE',
			checks:[],
			error:String(e).slice(0,200)
		}
	}
}
