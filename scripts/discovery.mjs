import {readFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {randomUUID} from 'node:crypto'

// Load .env if present
if(existsSync('.env')) process.loadEnvFile('.env')

const args = process.argv.slice(2)
let caseJsonPath = args[0]
let resumeUuid = null

// Parse arguments
for(let i = 0; i < args.length; i++) {
  if(args[i] === '--resume' && args[i + 1]) {
    resumeUuid = args[i + 1]
    i++
  } else if(!caseJsonPath) {
    caseJsonPath = args[i]
  }
}

if(!caseJsonPath) {
  console.error('Usage: node scripts/discovery.mjs <case-json-path> [--resume <uuid>]')
  process.exit(1)
}

// Validate resume UUID if provided
if(resumeUuid && !/^[a-f0-9-]{36}$/.test(resumeUuid)) {
  throw Error('Invalid resume UUID: must be valid UUID v4 format')
}

// Read and parse case JSON
const caseJsonContent = readFileSync(caseJsonPath, 'utf8')
const caseData = JSON.parse(caseJsonContent)
if(process.env.ANTIBODY_CHECK_ONLY==='1')caseData.repair=false

// Validate required fields
const required = ['repo', 'fix', 'target', 'file', 'test', 'siblings', 'repair']
for(const field of required) {
  if(!(field in caseData)) {
    throw Error(`Missing required field in case JSON: ${field}`)
  }
}

// Validate inputs are safe (no path traversal, secrets, personal data)
function validatePath(path) {
  if(path.includes('..') || path.startsWith('/') || path.startsWith('~') || 
     path.match(/^[A-Za-z]:\\/) || path.includes('$') || path.includes('%') ||
     path.includes('.env') || path.includes('secret') || path.includes('key') ||
     path.includes('password') || path.includes('token') || path.includes('credential')) {
    throw Error(`Unsafe path: ${path}`)
  }
}

validatePath(caseData.file)
validatePath(caseData.test)
if(Array.isArray(caseData.siblings)) {
  for(const sib of caseData.siblings) {
    validatePath(sib)
  }
}

// Use provided UUID or generate new one
const runUuid = resumeUuid || randomUUID()

// Create runs directory structure
const runsDir = resolve('runs', runUuid)
mkdirSync(runsDir, {recursive: true})

// Save case configuration
if(!resumeUuid)writeFileSync(resolve(runsDir, 'case.json'), JSON.stringify(caseData, null, 2) + '\n')

// Import and run discover
const {discover} = await import('../src/live/discover.ts')

try {
  const report = await discover(caseData, runsDir, Boolean(resumeUuid))
  console.log('Live run', runUuid)
  if(report.results.some(r=>r.error||!r.classification))process.exitCode=1; console.log('Report path:', resolve(runsDir, 'report.json'))
  
} catch(error) {
  console.error('Discovery failed:', error.message)
  process.exit(1)
}
