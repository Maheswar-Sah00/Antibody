import {shiftPath} from './shift-path.mjs'
import {readdirSync} from 'node:fs'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

const SHA_RE = /^[a-f0-9]{40}$/
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

function load(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null }
}

function loadLines(p) {
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(x => { try { return JSON.parse(x) } catch { return null } }).filter(Boolean)
}

function validUtc(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString()
}

function validNum(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

function validSha(v) {
  if (typeof v === 'string' && SHA_RE.test(v)) return v
  return null
}

const STAGE_NAMES = new Set(['history', 'investigate', 'propose1', 'evaluate1', 'propose2', 'evaluate2', 'review', 'historian', 'investigator', 'join'])
const VERDICTS = new Set(['REPRODUCED','REVIEW_READY', 'REJECTED','UNVERIFIED', 'NOT_REPRODUCED', 'INCONCLUSIVE', 'UNSTABLE', 'HISTORICAL_ONLY', 'NO_CANDIDATE', 'ANALYSIS_INCOMPLETE'])
const EVENT_KINDS = new Set(['started', 'finished', 'error'])
const TASK_STATES = new Set(['success', 'failure'])
const CLASSIFICATIONS = new Set(['CLEAN', 'CONFIRMED', 'INCONCLUSIVE'])

const shiftUuid = process.argv[2]
if (!shiftUuid || !UUID_RE.test(shiftUuid)) {
  process.stderr.write('Usage: node scripts/audit.mjs SHIFTUUID\n')
  process.exit(1)
}

const shiftDir = shiftPath(process.argv[2])
const statusPath = join(shiftDir, 'status.json')
const eventsPath = join(shiftDir, 'events.jsonl')

const status = load(statusPath)
const events = loadLines(eventsPath)

if (!status || !events.length) {
  process.stderr.write('No shift data found\n')
  process.exit(1)
}

// Shift-level timing from events
const heartbeats = events.filter(e => e.event === 'heartbeat')
const suspensions = events.filter(e => e.event === 'suspension_detected')

const shiftStartMs = validNum(status.start)
const shiftEndMs = status.end != null ? validNum(status.end) : null
const elapsedMs = status.elapsedMs != null ? validNum(status.elapsedMs) : (shiftEndMs && shiftStartMs ? shiftEndMs - shiftStartMs : null)
const smoke = status.smoke === true

// Compute gaps between consecutive timed events (heartbeats + boundaries)
function computeGaps(evList, startMs, endMs) {
  const times = [startMs, ...evList.map(e => validNum(e.time)).filter(t => t !== null), endMs].filter(t => t !== null)
  times.sort((a, b) => a - b)
  let maxGap = 0
  let maxGapStart = null
  let maxGapEnd = null
  for (let i = 1; i < times.length; i++) {
    const g = times[i] - times[i - 1]
    if (g > maxGap) {
      maxGap = g
      maxGapStart = times[i - 1]
      maxGapEnd = times[i]
    }
  }
  return { maxGapMs: maxGap, maxGapStartUtc: maxGapStart ? validUtc(maxGapStart) : null, maxGapEndUtc: maxGapEnd ? validUtc(maxGapEnd) : null }
}

const { maxGapMs, maxGapStartUtc, maxGapEndUtc } = computeGaps(heartbeats, shiftStartMs, shiftEndMs)

// Active sum = sum of task durations
const activeSumMs = (status.durations || []).reduce((a, v) => a + (validNum(v) || 0), 0)

// Per-task evidence
const tasks = []
for (const r of (status.results || [])) {
  const evidenceId = typeof r.evidenceId === 'string' && UUID_RE.test(r.evidenceId) ? r.evidenceId : null
  const taskState = TASK_STATES.has(r.status) ? r.status : null
  const taskIndex = typeof r.taskIndex === 'number' ? r.taskIndex : null

  const rpt=evidenceId && load(join('runs',evidenceId,'report.json'))
  let evidenceAudit=null
  if(rpt){
    const isHistorical=!Array.isArray(rpt.results)
    const evLines = loadLines(join('runs', evidenceId, 'events.jsonl'))

    const stageEvents = {}
    for (const ev of evLines) {
      const sn = STAGE_NAMES.has(ev.stage) ? ev.stage : ['clean.js','json.js'].includes(ev.stage)?ev.stage:null
      const ek = EVENT_KINDS.has(ev.event) ? ev.event : null
      if (!sn || !ek) continue
      if (!stageEvents[sn]) stageEvents[sn] = {}
      stageEvents[sn][ek] = validUtc(ev.at)
    }

    const verdictVal = rpt && VERDICTS.has(rpt.state) ? rpt.state : null

    // Candidate SHA from best attempt proposal
    let gate=null,passed=null,candidateSha = null
    let gateSha = null
    let shaMatch = null
    let testsBefore = null
    let testsAfter = null
    let targetTestCount = null

    if (rpt) {
      const h = rpt.history
      if (h) {
        testsBefore = validNum(h.before && h.before.count)
        testsAfter = validNum(h.after && h.after.count)
      }
      if (rpt.investigation && rpt.investigation.checks) {
        targetTestCount = validNum(rpt.investigation.checks.count)
      }

      const attempts = Array.isArray(rpt.attempts) ? rpt.attempts : []
      const best = attempts.at(-1)
      if (best && best.proposal && !best.proposal.skipped && !best.proposal.failed) {
        candidateSha = validSha(best.proposal.sha)
        if (best.evaluation && best.evaluation.sonar) {
          gate=best.evaluation.sonar.gate; passed=best.evaluation.run?.pass && best.evaluation.run.count; gateSha = validSha(best.evaluation.sonar.analyzed)
        }
        shaMatch = candidateSha !== null && gateSha !== null ? candidateSha === gateSha : null
      }
    }

    // Tirion steps from attemptN/tirion.json
    const tirionSteps = []
    for (let n = 1; n <= 2; n++) {
      const tp = join('runs', evidenceId, 'attempt' + n, 'tirion.json')
      const tr = load(tp)
      if (tr) {
        tirionSteps.push({
          attempt: n,
          steps: validNum(tr.steps),
          toolCalls: validNum(tr.tools && tr.tools.calls != null ? tr.tools.calls : (tr.tools != null ? Object.values(tr.tools).reduce((a, v) => a + (validNum(v) || 0), 0) : null))
        })
      }
    }

    // Sibling classifications from discover-mode report results
    let siblingClassCounts = {CLEAN: 0, CONFIRMED: 0, INCONCLUSIVE: 0}
    if (rpt && Array.isArray(rpt.results)) {
      for (const sr of rpt.results) {
        const cls = CLASSIFICATIONS.has(sr.classification) ? sr.classification : 'INCONCLUSIVE'
        siblingClassCounts[cls] = (siblingClassCounts[cls] || 0) + 1
      }
    }

    if(!isHistorical){
      const root=join('runs',evidenceId)
      targetTestCount=validNum(load(join(root,'investigator.json'))?.checks?.count)
      for(const name of readdirSync(root).filter(n=>/^[0-9a-f]{16}-evidence$/.test(n))){
        const receipt=load(join(root,name,'ask.receipt.json'))
        if(receipt)tirionSteps.push({steps:validNum(receipt.steps),toolCalls:validNum(receipt.tools?.calls)})
      }
      const p=rpt.results.find(r=>r.repaired)
      if(p){
        candidateSha=validSha(p.sha);gateSha=validSha(p.sonar?.analyzed)
        shaMatch=!!candidateSha&&candidateSha===gateSha
        gate=p.sonar?.gate;passed=p.validation?.passed&&p.validation.count
      }
    }
    evidenceAudit = {
      gate:['OK','ERROR','WARN'].includes(gate)?gate:null,
      candidateTestsPassed:validNum(passed),
      parentFailed:rpt.history?.before?.pass===false,
      fixedPassed:rpt.history?.after?.pass===true,
      target:validSha(rpt.config?.target),fix:validSha(rpt.config?.fixed??rpt.config?.fix),
      id: evidenceId,
      historical: isHistorical,
      verdict: verdictVal,
      candidateSha,
      gateSha,
      shaMatchesCandidate: shaMatch,
      testsBefore,
      testsAfter,
      targetTestCount,
      stages: stageEvents,
      tirionSteps: tirionSteps.length ? tirionSteps : null,
      siblingClassifications: (siblingClassCounts.CLEAN + siblingClassCounts.CONFIRMED + siblingClassCounts.INCONCLUSIVE) > 0 ? siblingClassCounts : null
    }
  }

  tasks.push({
    taskIndex,
    state: taskState,
    durationMs: validNum(r.durationMs),
    startUtc: validUtc(r.startTime),
    endUtc: validUtc(r.endTime),
    exit: typeof r.exit === 'number' ? r.exit : null,
    evidenceId,
    evidence: evidenceAudit
  })
}

// Seven-hour completeness check
const SEVEN_HOURS_MS = 7 * 60 * 60 * 1000
const GAP_LIMIT_MS = 100000
const REQUIRED_SUCCESSES = 43

const completedSuccesses = tasks.filter(t => t.state === 'success').length
const noMissingReports = tasks.every((t,i)=>t.evidenceId&&t.taskIndex===i&&t.exit===0&&t.evidence?.stages[t.evidence.historical?'review':'join']?.finished)&&new Set(tasks.map(t=>t.evidenceId)).size===tasks.length
const noSuspensions = (validNum(status.suspensions) || 0) === 0
const noLargeGap = maxGapMs <= GAP_LIMIT_MS
const durationOk = elapsedMs !== null && elapsedMs >= SEVEN_HOURS_MS
const enoughSuccesses = completedSuccesses >= REQUIRED_SUCCESSES
const notSmoke = !smoke

const sevenHourFlag = !!shiftEndMs&&shiftEndMs-shiftStartMs===elapsedMs&&tasks.length===43&&status.taskCount===43&&suspensions.length===0&&events.some(e=>e.event==='shift_completed'&&e.success===true)&&enoughSuccesses && noMissingReports && noSuspensions && noLargeGap && durationOk && notSmoke

const out = {
  shiftId: shiftUuid,
  smoke,
  startUtc: validUtc(shiftStartMs),
  endUtc: shiftEndMs ? validUtc(shiftEndMs) : null,
  elapsedMs,
  activeSumMs,
  largestGapMs: maxGapMs,
  largestGapStartUtc: maxGapStartUtc,
  largestGapEndUtc: maxGapEndUtc,
  heartbeatUtc:heartbeats.map(e=>validUtc(e.time)),
  heartbeatCount: heartbeats.length,
  suspensionCount: suspensions.length,
  taskCount: validNum(status.taskCount),
  completedCount: validNum(status.completedCount),
  successCount: completedSuccesses,
  sevenHourCompleteUninterrupted: sevenHourFlag,
  tasks
}

process.stdout.write(JSON.stringify(out) + '\n')
