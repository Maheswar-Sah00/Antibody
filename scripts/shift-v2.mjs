import {appendFileSync,existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'

const execFileAsync = promisify(execFile)

// Parse command-line arguments
const [planFile='plan.json',...args] = process.argv.slice(2)
const smoke = args.includes('--smoke')

// Load plan from JSON file
const plan = JSON.parse(readFileSync(planFile, 'utf8'))
if (!Array.isArray(plan) || plan.length === 0) {
  throw new Error(`Plan must be a non-empty array of {args:string[],label:string}`)
}

// Validate plan entries and length
if (!smoke && plan.length !== 43) {
  throw new Error(`Plan must have exactly 43 tasks (got ${plan.length}), unless --smoke`)
}
const seenArgs = new Set()
for (const entry of plan) {
  if (!Array.isArray(entry.args) || typeof entry.label !== 'string') {
    throw new Error('Each plan entry must have args (string[]) and label (string)')
  }
  if (!smoke) {
    const argsStr = JSON.stringify(entry.args)
    if (seenArgs.has(argsStr)) {
      throw new Error(`Duplicate task args: ${argsStr}`)
    }
    seenArgs.add(argsStr)
  }
}

// Validate entrypoint: must be scripts/discovery.mjs or src/live/main.ts with 'run' arg
function validateEntrypoint(taskArgs) {
  if (taskArgs.length === 0) return false
  const entrypoint = taskArgs[0]
  return entrypoint==='scripts/discovery.mjs'||(entrypoint==='src/live/main.ts'&&taskArgs[1]==='run')
}

for (const entry of plan) {
  if (!validateEntrypoint(entry.args)) {
    throw new Error(`Invalid entrypoint: tasks must call scripts/discovery.mjs or src/live/main.ts with 'run' argument. Got: ${JSON.stringify(entry.args)}`)
  }
}

// In smoke mode, run only the first task
const hosted=args.includes('--hosted')
const segment=Number(process.env.SEGMENT)
if(hosted&&(![1,2].includes(segment)||process.env.ANTIBODY_CHECK_ONLY!=='1'))throw Error('Hosted shifts require a valid read-only segment')
const tasks = smoke ? [plan[0]] : hosted ? (segment===1?plan.slice(0,22):plan.slice(22)) : plan

// Setup shift directory and logging
const shiftId = randomUUID()
const shiftDir = resolve('runs', 'shift-v2', shiftId)
mkdirSync(shiftDir, {recursive: true})

const eventsFile = join(shiftDir, 'events.jsonl')
const statusFile = join(shiftDir, 'status.json')

// Write initial status
const startTime = Date.now()
const initialStatus = {
  pid: process.pid,
  start: startTime,
  end: null,
  smoke,
  taskCount: tasks.length,
  completedCount: 0,
  results: [],
  durations: [],
  evidence: [],
  heartbeats: 0,
  suspensions: 0,
  lastHeartbeat: startTime
}
writeFileSync(statusFile, JSON.stringify(initialStatus, null, 2))

console.log(`Shift ${shiftId}`)
console.log(`Output directory: ${shiftDir}`)
console.log(`Tasks: ${tasks.length}`)
console.log(`Smoke mode: ${smoke}`)

// Emit event to events log
const emit = (event, fields = {}) => {
  const e = {
    time: Date.now(),
    at: new Date().toISOString(),
    event,
    pid: process.pid,
    ...fields
  }
  appendFileSync(eventsFile, JSON.stringify(e) + '\n')
  console.log(e.at, event, fields.state ?? fields.id ?? '')
}

emit('shift_started', {id: shiftId, tasks: tasks.length, smoke})

// Timing configuration
const HEARTBEAT_INTERVAL = 30000 // 30 seconds
const MIN_SHIFT_DURATION = 25200000 // 7 hours
const CADENCE = hosted ? 620000 : 600000 // 10 minutes between task starts
const TASK_TIMEOUT = 900000 // 15 minutes per task
const SUSPENSION_THRESHOLD = 100000 // 100 seconds gap to trigger suspension alert
const EXTENSION_CADENCE = 600000 // 10 minutes for git ls-remote extension

// Start time and calculate schedule
const shiftStart = Date.now()

let nextTaskStart = shiftStart
let taskIndex = 0
let continuousCoveragePeriod = shiftStart
let suspensionCount = 0, lastHeartbeat = shiftStart

// Heartbeat loop
const heartbeatTimer = setInterval(() => {
  const now = Date.now()
  const timeSinceContinuous = now - lastHeartbeat; lastHeartbeat = now
  
  if (timeSinceContinuous > SUSPENSION_THRESHOLD) {
    suspensionCount++
    emit('suspension_detected', {
      gapMs: timeSinceContinuous,
      continuousCoverageReset: true
    })
    continuousCoveragePeriod = now
  }
  
  emit('heartbeat', {
    uptime: now - shiftStart,
    gap: timeSinceContinuous,
    taskIndex,
    taskCount: tasks.length
  })
  
  const status = JSON.parse(readFileSync(statusFile, 'utf8'))
  status.heartbeats += 1
  status.suspensions = suspensionCount
  status.lastHeartbeat = now
  writeFileSync(statusFile, JSON.stringify(status, null, 2))
}, HEARTBEAT_INTERVAL)

try {
  // Main task execution loop
  while (taskIndex < tasks.length) {
    const now = Date.now()
    
    // Check if we can run this task
    const isLastTask = taskIndex === tasks.length - 1
    if (now < nextTaskStart) {
      const delay = nextTaskStart - now
      await wait(delay)
    }
    
    const taskStartTime = Date.now()
    const task = tasks[taskIndex]
    const taskLabel = task.label || `task_${taskIndex}`
    const taskId = randomUUID()
    const taskDir = join(shiftDir, taskId)
    mkdirSync(taskDir, {recursive: true})
    
    emit('task_start', {
      taskIndex,
      taskId,
      label: taskLabel
    })
    
    // Prepare environment and run task with execFile (non-blocking)
    const env = {...process.env}
    let result
    try {
      result = await execFileAsync(
        process.execPath,
        task.args,
        {
          encoding: 'utf8',
          env,
          timeout: TASK_TIMEOUT,
          windowsHide: true,
          stdio: ['inherit', 'pipe', 'pipe']
        }
      )
      result.status = 0
    } catch (error) {
      result = {
        status: error.status ?? 1,
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
        code: error.code
      }
    }
    
    const taskDuration = Date.now() - taskStartTime
    
    // Parse evidence ID from stdout: "Live run <UUID>"
    let evidenceId = null
    if (result.stdout) {
      const match = result.stdout.match(/Live run\s+([a-f0-9-]{36})/)
      if (match) {
        evidenceId = match[1]
      }
    }
    
    // Capture output to task log
    if (result.stdout) {
      writeFileSync(join(taskDir, 'stdout.log'), result.stdout)
    }
    if (result.stderr) {
      writeFileSync(join(taskDir, 'stderr.log'), result.stderr)
    }
    
    const taskStatus = result.status === 0 ? 'success' : 'failure'
    emit('task_finish', {
      taskIndex,
      taskId,
      label: taskLabel,
      state: taskStatus,
      elapsedMs: taskDuration,
      exit: result.status,
      evidenceId,
      timeout: result.code === 'ETIMEDOUT' ? 'timeout' : 'completed'
    })
    
    // Update status
    const status = JSON.parse(readFileSync(statusFile, 'utf8'))
    status.completedCount += 1
    status.results.push({
      taskId,
      taskIndex,
      label: taskLabel,
      status: taskStatus,
      startTime: taskStartTime,
      endTime: taskStartTime + taskDuration,
      durationMs: taskDuration,
      exit: result.status,
      evidenceId
    })
    status.durations.push(taskDuration)
    status.evidence.push(evidenceId || taskId)
    writeFileSync(statusFile, JSON.stringify(status, null, 2))
    
    // For last stage: extend with git ls-remote every 10 minutes after schedule
    if (isLastTask && !smoke && !hosted) {
      const timeSinceContinuous = Date.now() - continuousCoveragePeriod
      if (timeSinceContinuous < MIN_SHIFT_DURATION) {
        let lastExtensionTime = taskStartTime
        while (Date.now() - continuousCoveragePeriod < MIN_SHIFT_DURATION) {
          const nextExtensionTime = lastExtensionTime + EXTENSION_CADENCE
          if (Date.now() < nextExtensionTime) {
            await wait(nextExtensionTime - Date.now())
          }
          
          try {
            await execFileAsync('git', ['-C','runs/targets/pretty-ms','ls-remote','origin','HEAD'], {
              encoding: 'utf8',
              timeout: 30000,
              windowsHide: true
            })
            emit('extension_git_check', {
              taskIndex,
              timestamp: Date.now()
            })
          } catch (error) {
            emit('extension_git_check_failed', {
              taskIndex,
              error: error.message
            })
          }
          
          lastExtensionTime = Date.now()
        }
      }
    }
    
    taskIndex += 1
    nextTaskStart += CADENCE
  }
  
  if(JSON.parse(readFileSync(statusFile,'utf8')).results.some(r=>r.exit!==0||!r.evidenceId)) process.exitCode=1
  emit('shift_completed', {
    tasks: taskIndex,
    success: JSON.parse(readFileSync(statusFile,'utf8')).results.every(r=>r.exit===0)
  })
} finally {
  clearInterval(heartbeatTimer)
  
  const endTime = Date.now()
  const finalStatus = JSON.parse(readFileSync(statusFile, 'utf8'))
  finalStatus.continuousMs=endTime-continuousCoveragePeriod; finalStatus.end = endTime
  finalStatus.elapsedMs = endTime - startTime
  finalStatus.elapsedSeconds = (endTime - startTime) / 1000
  writeFileSync(statusFile, JSON.stringify(finalStatus, null, 2))
  
  console.log(`\nShift complete: ${finalStatus.elapsedSeconds.toFixed(1)}s, ${finalStatus.completedCount}/${finalStatus.taskCount} tasks`)
}
