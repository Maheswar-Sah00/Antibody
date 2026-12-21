/**
 * continuous-report.mjs
 * Generates an offline HTML dashboard and summary JSON from Antibody continuous run data.
 * Usage: node scripts/continuous-report.mjs
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

// ─── Paths ────────────────────────────────────────────────────────────────────

const root = resolve('runs/continuous/active')
const outDir = resolve('runs/continuous/report')
mkdirSync(outDir, { recursive: true })

// ─── Helpers ──────────────────────────────────────────────────────────────────

function readJsonl(p) {
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => { try { return JSON.parse(line) } catch { return null } })
    .filter(Boolean)
}

function readJson(p, fallback = null) {
  if (!existsSync(p)) return fallback
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return fallback }
}

function esc(s) {
  if (s == null) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
}

function shortId(id) {
  return id ? String(id).slice(0, 8) : ''
}

function fmtDuration(ms) {
  if (ms == null || Number.isNaN(ms)) return '—'
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m ${s}s`
  return `${s}s`
}

function fmtDate(ts) {
  if (!ts) return '—'
  try { return new Date(ts).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' } catch { return '—' }
}

// ─── Load data ────────────────────────────────────────────────────────────────

const events = readJsonl(join(root, 'events.jsonl'))
const results = readJsonl(join(root, 'results.jsonl'))
// Older evidence recorded names only. Require fresh assertion evidence for confirmation.
for(const r of results){
 if(r.status==='REPRODUCED'&&r.signatureVerified!==true)r.status='NEEDS_ASSERTION_REVIEW'
}
const queue = readJson(join(root, 'queue.json'), [])
const status = readJson(join(root, 'status.json'), { succeeded: [], failed: [], errors: {} })

// ─── Determine run state ──────────────────────────────────────────────────────

const shiftStart = events.find(e => e.event === 'shift_start')
const shiftEnd = events.find(e => e.event === 'shift_end')
const gapAbort = events.find(e => e.event === 'gap_abort')

let runState // 'live' | 'complete' | 'interrupted'
if (!shiftStart) {
  runState = 'live' // no data yet, may still be starting
} else if (shiftEnd) {
  runState = shiftEnd.interrupted || gapAbort ? 'interrupted' : 'complete'
} else {
  runState = gapAbort || Date.now()-Date.parse(events.at(-1).timestamp)>100000 ? 'interrupted' : 'live'
}

const shiftStartTs = shiftStart?.timestamp
const shiftEndTs = shiftEnd?.timestamp ?? (runState === 'live' ? new Date().toISOString() : events.at(-1)?.timestamp)

// ─── Wall-time and gap analysis ───────────────────────────────────────────────

// Collect job_start / job_end intervals per job_id
const jobIntervals = new Map()
for (const e of events) {
  if (e.event === 'job_start') {
    jobIntervals.set(e.job_id, { start: e.timestamp, end: null })
  } else if (e.event === 'job_end' || e.event === 'job_error') {
    const iv = jobIntervals.get(e.job_id)
    if (iv) iv.end = e.timestamp
  }
}

// Convert to ms intervals and merge overlapping (parallel) spans
const rawIntervals = [...jobIntervals.values()]
  .filter(iv => iv.start)
  .map(iv => [new Date(iv.start).getTime(), iv.end ? new Date(iv.end).getTime() : Date.now()])
  .sort((a, b) => a[0] - b[0])

function mergeIntervals(ivs) {
  if (!ivs.length) return []
  const merged = [ivs[0].slice()]
  for (let i = 1; i < ivs.length; i++) {
    const last = merged[merged.length - 1]
    if (ivs[i][0] <= last[1]) {
      last[1] = Math.max(last[1], ivs[i][1])
    } else {
      merged.push(ivs[i].slice())
    }
  }
  return merged
}

const mergedIntervals = mergeIntervals(rawIntervals)
const activeWallMs = mergedIntervals.reduce((sum, [a, b]) => sum + (b - a), 0)

// Largest gap: consider shift_start and shift_end as edges
const shiftStartMs = shiftStartTs ? new Date(shiftStartTs).getTime() : null
const shiftEndMs = shiftEndTs ? new Date(shiftEndTs).getTime() : null

let largestGapMs = 0
{
  const points = []
  if (shiftStartMs) points.push(shiftStartMs)
  for (const [a, b] of mergedIntervals) { points.push(a); points.push(b) }
  if (shiftEndMs) points.push(shiftEndMs)
  // Sort and find largest gap between paired boundaries: end → next start
  // Gaps are between: shift_start→first_job_start, job_end→next_job_start, last_job_end→shift_end
  const edgeGaps = []
  if (shiftStartMs && mergedIntervals.length) {
    edgeGaps.push(mergedIntervals[0][0] - shiftStartMs)
  }
  for (let i = 0; i + 1 < mergedIntervals.length; i++) {
    edgeGaps.push(mergedIntervals[i + 1][0] - mergedIntervals[i][1])
  }
  if (shiftEndMs && mergedIntervals.length) {
    edgeGaps.push(shiftEndMs - mergedIntervals[mergedIntervals.length - 1][1])
  }
  // Also gap if no jobs at all
  if (!mergedIntervals.length && shiftStartMs && shiftEndMs) {
    edgeGaps.push(shiftEndMs - shiftStartMs)
  }
  largestGapMs = edgeGaps.length ? Math.max(0, ...edgeGaps) : 0
}

const totalElapsedMs = shiftStartMs && shiftEndMs ? shiftEndMs - shiftStartMs : null

// 8-hour shift flag: requires elapsed >= 8h AND no gap > 100s AND no interrupted restart
const EIGHT_HOURS_MS = 8 * 3600000
const GAP_LIMIT_MS = 100000
const restartDetected = (() => {
  // Multiple shift_start events = restarted process
  const starts = events.filter(e => e.event === 'shift_start')
  return starts.length > 1
})()

const times = [shiftStartMs,...events.filter(e=>e.event==='heartbeat').map(e=>Date.parse(e.timestamp)),shiftEndMs].filter(Number.isFinite)
const pulseGap = times.slice(1).reduce((m,v,i)=>Math.max(m,v-times[i]),0)
const eightHourFlag = pulseGap<=GAP_LIMIT_MS &&
  totalElapsedMs != null &&
  totalElapsedMs >= EIGHT_HOURS_MS &&
  largestGapMs <= GAP_LIMIT_MS &&
  !restartDetected &&
  runState === 'complete'

// ─── Queue mapping: job id → repo and kind ───────────────────────────────────

const queueMap = new Map()
for (const job of queue) {
  queueMap.set(job.id, job)
}

// ─── Mutation vs timezone trial classification ────────────────────────────────

// A "timezone trial" is a mutation job for a repo/file with zone !== 'UTC' (date-fns date DST sweep)
// An "injected mutation" is any mutation job
// Planned distinct changes distinct by (repo, payload.mutant.id) if available, else by job.id for mutation kind

function classifyJob(job) {
  if (!job) return 'unknown'
  if (job.kind === 'history') return 'history'
  if (job.kind === 'repair') return 'repair'
  if (job.kind === 'mutation') {
    const zone = job.payload?.zone
    if (zone && zone !== 'UTC') return 'tz_trial'
    return 'mutation'
  }
  return 'unknown'
}

// Unique mutations: distinct (repo, payload.mutant.id) for mutation kind
const uniqueMutationKeys = new Set()
const tzTrialIds = new Set()
let totalMutations = 0
let totalTzTrials = 0

for (const job of queue) {
  const cls = classifyJob(job)
  if (cls === 'mutation'||cls === 'tz_trial') {
    totalMutations++
    const mutId = job.payload?.mutant?.id ?? job.id
    uniqueMutationKeys.add(job.repo + '::' + mutId)
  } if (cls === 'tz_trial') {
    totalTzTrials++
    tzTrialIds.add(job.id)
  }
}

const uniqueMutationCount = uniqueMutationKeys.size

// ─── Result classification ────────────────────────────────────────────────────

// Statuses from engine:
// mutation path: KILLED, SURVIVED, UNSTABLE, INCONCLUSIVE, NO_BASELINE, TEST_PATCH_READY
// history/repair path: UNSUPPORTED_OR_UNPROVEN, INTERRUPTED_REVIEW, plus live-run states
// testEngineer produces TEST_PATCH_READY (quality.accepted)
// survived jobs NOT marked TEST_PATCH_READY = SURVIVED review leads
// NO_BASELINE = no baseline
// INCONCLUSIVE = inconclusive

const statusGroups = {
  killed: [],
  survived: [],
  test_patch_ready: [],
  no_baseline: [],
  inconclusive: [],
  historical_replay: [],   // history/repair with actual live-run state (not generated/unsupported)
  review_ready: [], // TEST_PATCH_READY from history kind
  unsupported: [],
  interrupted_review: [],
  unstable: [],
  other: [],
}

for (const r of results) {
  const job = queueMap.get(r.id)
  const kind = job?.kind ?? r.kind
  const status = r.status

  if (status === 'KILLED') statusGroups.killed.push(r)
  else if (status === 'TEST_PATCH_READY') statusGroups.test_patch_ready.push(r)
  else if (status === 'SURVIVED') statusGroups.survived.push(r)
  else if (status === 'NO_BASELINE') statusGroups.no_baseline.push(r)
  else if (status === 'INCONCLUSIVE') statusGroups.inconclusive.push(r)
  else if (status === 'UNSTABLE') statusGroups.unstable.push(r)
  else if (status === 'INTERRUPTED_REVIEW') statusGroups.interrupted_review.push(r)
  else if (status === 'UNSUPPORTED_OR_UNPROVEN') statusGroups.unsupported.push(r)
  else if (status==='REVIEW_READY' && r.gate==='OK') statusGroups.review_ready.push(r)
  else if (kind === 'history' || kind === 'repair') statusGroups.historical_replay.push(r)
  else statusGroups.other.push(r)
}

// ─── Aggregate by repo ────────────────────────────────────────────────────────

const byRepo = {}
for (const r of results) {
  if (!byRepo[r.repo]) byRepo[r.repo] = { total: 0, killed: 0, survived: 0, test_patch_ready: 0, no_baseline: 0, inconclusive: 0, other: 0 }
  const g = byRepo[r.repo]
  g.total++
  const s = r.status
  if (s === 'KILLED') g.killed++
  else if (s === 'SURVIVED') g.survived++
  else if (s === 'TEST_PATCH_READY') g.test_patch_ready++
  else if (s === 'NO_BASELINE') g.no_baseline++
  else if (s === 'INCONCLUSIVE') g.inconclusive++
  else g.other++
}

// ─── Queue stats ──────────────────────────────────────────────────────────────

const queueTotal = queue.length
const queueByKind = {}
for (const job of queue) {
  const cls = classifyJob(job)
  queueByKind[cls] = (queueByKind[cls] ?? 0) + 1
}

const completedIds = new Set([...(status.succeeded ?? []), ...(status.failed ?? [])])
const queuePending = queue.filter(j => !completedIds.has(j.id)).length
const queueComplete = queue.filter(j => completedIds.has(j.id)).length

// ─── Evidence ledger and next actions ────────────────────────────────────────

const nextActions = []
const unverified=results.filter(r=>r.status==='NEEDS_ASSERTION_REVIEW').length
if(unverified)nextActions.push({priority:'warn',action:'Compare old and current failure values before claiming a reproduction',count:unverified})

if(statusGroups.review_ready.length)nextActions.push({priority:'high',action:'Review verified repair patches',count:statusGroups.review_ready.length})
if (statusGroups.test_patch_ready.length > 0) {
  nextActions.push({ priority: 'high', action: 'Review TEST_PATCH_READY patches', count: statusGroups.test_patch_ready.length, repos: [...new Set(statusGroups.test_patch_ready.map(r => r.repo))] })
}
if (statusGroups.survived.length > 0) {
  nextActions.push({ priority: 'medium', action: 'Investigate SURVIVED mutants (no kill test found)', count: statusGroups.survived.length, repos: [...new Set(statusGroups.survived.map(r => r.repo))] })
}
if (statusGroups.no_baseline.length > 0) {
  nextActions.push({ priority: 'low', action: 'Fix NO_BASELINE (test suite may be broken)', count: statusGroups.no_baseline.length, repos: [...new Set(statusGroups.no_baseline.map(r => r.repo))] })
}
if (statusGroups.inconclusive.length > 0) {
  nextActions.push({ priority: 'low', action: 'Review INCONCLUSIVE results (flaky tests?)', count: statusGroups.inconclusive.length, repos: [...new Set(statusGroups.inconclusive.map(r => r.repo))] })
}
if (statusGroups.historical_replay.length > 0) {
  nextActions.push({ priority: 'info', action: 'Inspect historical comparisons', count: statusGroups.historical_replay.length })
}
if (runState === 'interrupted') {
  nextActions.push({ priority: 'warn', action: 'Run was interrupted — rerun to complete remaining jobs', count: queuePending })
}

// ─── Summary JSON ─────────────────────────────────────────────────────────────

const summary = {
  generated: new Date().toISOString(),
  runState,
  timing: {
    shiftStart: shiftStartTs ?? null,
    shiftEnd: shiftEndTs ?? null,
    totalElapsedMs,
    activeWallMs,
    largestGapMs,
    heartbeatGapMs:pulseGap,
    eightHourFlag,
    restartDetected,
  },
  queue: {
    total: queueTotal,
    complete: queueComplete,
    pending: queuePending,
    byKind: queueByKind,
    uniqueMutations: uniqueMutationCount,
    tzTrials: totalTzTrials,
  },
  results: {
    total: results.length,
    killed: statusGroups.killed.length,
    survived: statusGroups.survived.length,
    test_patch_ready: statusGroups.test_patch_ready.length,
    no_baseline: statusGroups.no_baseline.length,
    inconclusive: statusGroups.inconclusive.length,
    unstable: statusGroups.unstable.length,
    historical_replay: statusGroups.historical_replay.length,
    review_ready: statusGroups.review_ready.length,
    unsupported: statusGroups.unsupported.length,
    interrupted_review: statusGroups.interrupted_review.length,
    other: statusGroups.other.length,
  },
  byRepo,
  nextActions,
}

writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2))

// ─── HTML Report ──────────────────────────────────────────────────────────────

const stateBadge = {
  live: '<span class="badge badge-live">● LIVE</span>',
  complete: '<span class="badge badge-complete">✓ COMPLETE</span>',
  interrupted: '<span class="badge badge-interrupted">⚠ INTERRUPTED</span>',
}[runState] ?? ''

function statRow(label, value, cls = '') {
  return `<tr class="${esc(cls)}"><td>${esc(label)}</td><td>${value}</td></tr>`
}

function pill(label, n, color) {
  if (!n) return ''
  return `<span class="pill" style="background:${esc(color)}">${esc(label)} <strong>${n}</strong></span>`
}

function repoTable() {
  const repos = Object.keys(byRepo).sort((a,b)=>a.localeCompare(b))
  if (!repos.length) return '<p class="muted">No results yet.</p>'
  return `<table>
    <thead><tr>
      <th>Repo</th><th>Total</th><th>Killed</th><th>Survived</th>
      <th>Patch Ready</th><th>No Baseline</th><th>Inconclusive</th><th>Other</th>
    </tr></thead>
    <tbody>
    ${repos.map(r => {
      const g = byRepo[r]
      return `<tr>
        <td><strong>${esc(r)}</strong></td>
        <td>${g.total}</td>
        <td class="c-killed">${g.killed || '—'}</td>
        <td class="c-survived">${g.survived || '—'}</td>
        <td class="c-ready">${g.test_patch_ready || '—'}</td>
        <td class="c-warn">${g.no_baseline || '—'}</td>
        <td class="c-muted">${g.inconclusive || '—'}</td>
        <td class="c-muted">${g.other || '—'}</td>
      </tr>`
    }).join('')}
    </tbody></table>`
}

function resultsTable(rows, cols) {
  if (!rows.length) return '<p class="muted">None.</p>'
  const defaultCols = ['id', 'repo', 'file', 'status', 'mutation', 'zone']
  const show = cols ?? defaultCols
  return `<table>
    <thead><tr>${show.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>
    ${rows.map(r => `<tr>${show.map(c => {
      let v = r[c]
      if (c === 'id') v = shortId(r.id)
      if (c === 'status') return `<td><span class="status-${esc(String(v ?? '').toLowerCase().replace(/_/g,'-'))}">${esc(String(v ?? '—'))}</span></td>`
      return `<td>${esc(String(v ?? '—'))}</td>`
    }).join('')}</tr>`).join('')}
    </tbody></table>`
}

function timelineSection() {
  if (!mergedIntervals.length) return '<p class="muted">No job intervals recorded.</p>'
  const minT = mergedIntervals[0][0]
  const maxT = shiftEndMs ?? mergedIntervals[mergedIntervals.length - 1][1]
  const span = maxT - minT || 1
  const W = 600
  const outages=times.slice(1).map((t,i)=>t-times[i]>GAP_LIMIT_MS?`<rect x="${Math.max(0, (times[i]-minT)*W/span)}" y="10" width="${(t-times[i])*W/span}" height="20" fill="#f97316"/>`:'').join('')
  const bars = mergedIntervals.map(([a, b]) => {
    const x = Math.round(((a - minT) / span) * W)
    const w = Math.max(2, Math.round(((b - a) / span) * W))
    return `<rect x="${x}" y="10" width="${w}" height="20" rx="3" class="bar-active"/>`
  }).join('')
  return `<div class="timeline-wrap">
    <svg viewBox="0 0 600 40" width="100%" class="timeline-svg" aria-label="Activity timeline">
      <rect x="0" y="10" width="${W}" height="20" rx="3" class="bar-bg"/>
      ${bars}${outages}
    </svg>
    <div class="timeline-labels">
      <span>${esc(fmtDate(shiftStartTs))}</span>
      <span>${esc(fmtDate(shiftEndMs ? new Date(shiftEndMs).toISOString() : null))}</span>
    </div>
  </div>`
}

function nextActionsHtml() {
  if (!nextActions.length) return '<p class="muted">No actions needed.</p>'
  const pClass = { high: 'action-high', medium: 'action-med', low: 'action-low', warn: 'action-warn', info: 'action-info' }
  return nextActions.map(a => `
    <div class="action-item ${esc(pClass[a.priority] ?? '')}">
      <strong>${esc(a.action)}</strong>
      ${a.count != null ? `<span class="pill-sm">${a.count}</span>` : ''}
      ${a.repos ? `<span class="muted"> — ${a.repos.map(esc).join(', ')}</span>` : ''}
    </div>`).join('')
}

function queueBreakdown() {
  const lines = Object.entries(queueByKind).sort(([a],[b])=>a.localeCompare(b))
  if (!lines.length) return '<p class="muted">Empty queue.</p>'
  return `<ul class="kv-list">${lines.map(([k, v]) => `<li><span>${esc(k)}</span><strong>${v}</strong></li>`).join('')}</ul>`
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Antibody Continuous Run Report</title>
<style>
:root {
  --bg: #0f1a1a;
  --bg2: #152020;
  --bg3: #1c2b2b;
  --teal: #2dd4bf;
  --teal-dim: #14b8a6;
  --teal-pale: #99f6e4;
  --cream: #fefce8;
  --cream-dim: #fef9c3;
  --text: #e2f4f1;
  --muted: #94a3b8;
  --border: #2a3f3f;
  --red: #f87171;
  --green: #34d399;
  --yellow: #fbbf24;
  --orange: #fb923c;
  --blue: #60a5fa;
  --purple: #a78bfa;
}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font-family:'Segoe UI',system-ui,sans-serif;font-size:14px;line-height:1.6;padding:0}
h1,h2,h3{font-weight:600;letter-spacing:-0.01em}
h1{font-size:1.5rem;color:var(--teal-pale)}
h2{font-size:1.1rem;color:var(--teal);margin-bottom:.75rem;padding-bottom:.35rem;border-bottom:1px solid var(--border)}
h3{font-size:.9rem;color:var(--teal-dim);margin-bottom:.5rem}
a{color:var(--teal)}
.muted{color:var(--muted);font-size:.85em}

/* Layout */
header{background:var(--bg2);border-bottom:1px solid var(--border);padding:1rem 1.5rem;display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.report-meta{color:var(--muted);font-size:.82em;margin-left:auto}
main{max-width:1100px;margin:0 auto;padding:1.5rem}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:1rem;margin-bottom:1.25rem}
.grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem;margin-bottom:1.25rem}
@media(max-width:700px){.grid2,.grid3{grid-template-columns:1fr}}
.card{background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:1rem}
.section{margin-bottom:1.75rem}

/* Badges */
.badge{display:inline-block;border-radius:4px;padding:.15em .55em;font-size:.8em;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.badge-live{background:#065f46;color:#a7f3d0;animation:pulse 2s infinite}
.badge-complete{background:#064e3b;color:#6ee7b7}
.badge-interrupted{background:#78350f;color:#fcd34d}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.6}}

/* Stats table */
table{width:100%;border-collapse:collapse;font-size:.85rem}
th{text-align:left;color:var(--muted);font-weight:500;border-bottom:1px solid var(--border);padding:.4rem .6rem}
td{padding:.35rem .6rem;border-bottom:1px solid var(--border)}
tr:last-child td{border-bottom:none}
tr:hover td{background:var(--bg3)}
.c-killed{color:var(--green)}
.c-survived{color:var(--red)}
.c-ready{color:var(--teal-pale)}
.c-warn{color:var(--yellow)}
.c-muted{color:var(--muted)}

/* Status pills in results */
[class^="status-"]{display:inline-block;border-radius:3px;padding:.1em .4em;font-size:.78em;font-weight:600}
.status-killed{background:#065f46;color:#a7f3d0}
.status-survived{background:#7f1d1d;color:#fca5a5}
.status-test_patch_ready,.status-test-patch-ready{background:#1e3a5f;color:#93c5fd}
.status-no_baseline,.status-no-baseline{background:#451a03;color:#fcd34d}
.status-inconclusive{background:#2d1f4f;color:#c4b5fd}
.status-unstable{background:#3d2000;color:#fb923c}
.status-killed,.status-interrupted_review,.status-interrupted-review{background:#3d2000;color:#fb923c}
.status-unsupported_or_unproven,.status-unsupported-or-unproven{background:#1c1c2e;color:#94a3b8}

/* Pills */
.pill{display:inline-flex;align-items:center;gap:.35em;border-radius:20px;padding:.2em .75em;font-size:.82em;margin:.15em}
.pill-sm{display:inline-block;background:var(--bg3);border:1px solid var(--border);border-radius:10px;padding:.1em .5em;font-size:.8em}

/* Timeline */
.timeline-wrap{margin:.75rem 0}
.timeline-svg{display:block;border-radius:4px}
.bar-bg{fill:var(--bg3)}
.bar-active{fill:var(--teal)}
.timeline-labels{display:flex;justify-content:space-between;font-size:.75em;color:var(--muted);margin-top:.25rem}

/* KV list */
.kv-list{list-style:none;display:flex;flex-direction:column;gap:.35rem}
.kv-list li{display:flex;justify-content:space-between;padding:.2rem .4rem;background:var(--bg3);border-radius:4px;font-size:.85rem}

/* Stat cards */
.stat-card{text-align:center;padding:1rem}
.stat-num{font-size:2rem;font-weight:700;color:var(--teal-pale);line-height:1.1}
.stat-label{font-size:.78rem;color:var(--muted);margin-top:.2rem}

/* Next actions */
.action-item{padding:.6rem .85rem;border-radius:6px;margin-bottom:.5rem;border-left:3px solid}
.action-high{background:#0f2017;border-color:var(--green)}
.action-med{background:#1a1200;border-color:var(--yellow)}
.action-low{background:#0d1226;border-color:var(--blue)}
.action-warn{background:#1c0f00;border-color:var(--orange)}
.action-info{background:#0f1a2b;border-color:var(--purple)}

/* Collapsible sections */
details>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:.5rem;color:var(--teal);font-weight:600;font-size:.95rem;padding:.4rem 0}
details>summary::-webkit-details-marker{display:none}
details>summary::before{content:'▶';font-size:.7em;transition:transform .2s}
details[open]>summary::before{transform:rotate(90deg)}

/* Gap / flag callout */
.callout{padding:.6rem 1rem;border-radius:6px;margin:.5rem 0;font-size:.88rem}
.callout-ok{background:#052e16;border-left:3px solid var(--green);color:#a7f3d0}
.callout-warn{background:#1c1000;border-left:3px solid var(--yellow);color:#fde68a}
.callout-err{background:#1c0000;border-left:3px solid var(--red);color:#fca5a5}

/* Filters (pure CSS, no JS needed for basic show/hide on status) */
.filter-bar{display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:.75rem}
.filter-btn{background:var(--bg3);border:1px solid var(--border);color:var(--text);border-radius:4px;padding:.25em .7em;font-size:.8em;cursor:pointer}
.filter-btn:hover{border-color:var(--teal);color:var(--teal)}

/* Scrollable table wrapper */
.table-scroll{overflow-x:auto}
details[open]{padding-bottom:12px}header{flex-wrap:wrap}.card{min-width:0}.timeline-labels{flex-wrap:wrap;gap:4px}td{overflow-wrap:anywhere}#matches{color:var(--teal)}.action-item{flex-wrap:wrap}
@media(max-width:680px){.grid2,.grid4{grid-template-columns:1fr}.card{padding:14px}main{padding:12px}.timeline-svg{max-width:100%}header{padding:14px}h1{font-size:20px}}
</style>
</head>
<body>
<header>
  <h1>Antibody · Shift report</h1>
  ${stateBadge}
  <div class="report-meta">
    Generated ${esc(fmtDate(new Date().toISOString()))}
    &nbsp;|&nbsp; Shift started ${esc(fmtDate(shiftStartTs))}
  </div>
</header>

<main>
<section class="card section"><h2>Morning review</h2>
<p>${statusGroups.review_ready.length} repair candidates and ${statusGroups.test_patch_ready.length} test patches passed review gates. No changes were merged.</p>
<p>${statusGroups.survived.length} changes passed the original tests twice. Check whether they change observable behavior before treating them as missing coverage.</p>
<a style="color:var(--teal)" href="#search">Search all results ↓</a></section>

<!-- ── Overview cards ── -->
<div class="grid3 section">
  <div class="card stat-card">
    <div class="stat-num">${results.length}</div>
    <div class="stat-label">Jobs completed</div>
  </div>
  <div class="card stat-card">
    <div class="stat-num">${queuePending}</div>
    <div class="stat-label">Jobs remaining</div>
  </div>
  <div class="card stat-card">
    <div class="stat-num">${esc(fmtDuration(activeWallMs))}</div>
    <div class="stat-label">Time with open jobs</div>
  </div>
</div>

<!-- ── Timing & Health ── -->
<div class="card section">
  <h2>Timing &amp; Health</h2>
  ${timelineSection()}
  <table>
    ${statRow('Run state', stateBadge)}
    ${statRow('Total elapsed', esc(fmtDuration(totalElapsedMs ?? 0)))}
    ${statRow('Time with at least one job open', esc(fmtDuration(activeWallMs)))}
    ${statRow('Longest period between jobs',esc(fmtDuration(largestGapMs)))}
    ${statRow('Largest heartbeat gap',esc(fmtDuration(pulseGap)))}
    ${statRow('Restart detected', restartDetected ? '<span class="c-survived">Yes</span>' : '<span class="c-killed">No</span>')}
  </table>
  ${eightHourFlag
    ? `<div class="callout callout-ok">✓ 8-hour shift flag met: elapsed ≥ 8 h, largest gap ≤ 100 s, no restart, no interruption.</div>`
    : `<div class="callout callout-warn">8-hour shift flag NOT met (requires elapsed ≥ 8h, gap ≤ 100s, no restart, no interruption).</div>`}
  ${Math.max(pulseGap,largestGapMs) > GAP_LIMIT_MS
    ? `<div class="callout callout-err">Heartbeat or dispatch gap of ${esc(fmtDuration(Math.max(pulseGap,largestGapMs)))}. Open-job time includes this interruption.</div>`
    : ''}
</div>

<!-- ── Queue Breakdown ── -->
<div class="grid2 section">
  <div class="card">
    <h2>Queue Breakdown</h2>
    ${queueBreakdown()}
    <div style="margin-top:.75rem">
      ${pill('Total', queueTotal, '#1c3030')}
      ${pill('Complete', queueComplete, '#064e3b')}
      ${pill('Pending', queuePending, '#2d1f00')}
    </div>
    <div style="margin-top:.5rem;font-size:.82rem;color:var(--muted)">
      Unique injected mutations: <strong style="color:var(--teal-pale)">${uniqueMutationCount}</strong>
      &nbsp;·&nbsp; Planned non-UTC trials <strong style="color:var(--teal-pale)">${totalTzTrials}</strong>
    </div>
  </div>

  <div class="card">
    <h2>Results Summary</h2>
    <table>
      ${statRow('Killed (test found)', `<span class="c-killed">${statusGroups.killed.length}</span>`)}
      ${statRow('Survived (no kill test)', `<span class="c-survived">${statusGroups.survived.length}</span>`)}
      ${statRow('TEST_PATCH_READY', `<span class="c-ready">${statusGroups.test_patch_ready.length}</span>`)}
      ${statRow('No baseline', `<span class="c-warn">${statusGroups.no_baseline.length}</span>`)}
      ${statRow('Inconclusive', `<span class="c-muted">${statusGroups.inconclusive.length}</span>`)}
      ${statRow('Unstable', `<span class="c-muted">${statusGroups.unstable.length}</span>`)}
      ${statRow('Historical replays', `<span class="c-muted">${statusGroups.historical_replay.length}</span>`)}
      ${statRow('Review-ready repairs', `<span class="c-ready">${statusGroups.review_ready.length}</span>`)}
      ${statRow('Unsupported / unproven', `<span class="c-muted">${statusGroups.unsupported.length}</span>`)}
      ${statRow('Interrupted review', `<span class="c-warn">${statusGroups.interrupted_review.length}</span>`)}
    </table>
  </div>
</div>

<!-- ── By Repo ── -->
<div class="card section">
  <h2>Results by Repository</h2>
  <div class="table-scroll">${repoTable()}</div>
</div>

<!-- ── Next Actions ── -->
<div class="card section">
  <h2>Next Actions</h2>
  ${nextActionsHtml()}
</div>

<!-- ── Detailed Results ── -->
<div class="card section">
  <h2>Detailed results</h2>
  <label for="search">Find a repository, file or result</label>
  <input id="search" type="search" style="display:block;width:100%;font:inherit;padding:12px;margin:8px 0;border-radius:8px">
  <output id="matches" aria-live="polite"></output>

  ${statusGroups.test_patch_ready.length ? `
  <details>
    <summary>TEST_PATCH_READY (${statusGroups.test_patch_ready.length})</summary>
    <div class="table-scroll">${resultsTable(statusGroups.test_patch_ready, ['id','repo','file','line','mutation','zone'])}</div>
  </details>` : ''}

  ${statusGroups.survived.length ? `
  <details>
    <summary>SURVIVED — review leads (${statusGroups.survived.length})</summary>
    <div class="table-scroll">${resultsTable(statusGroups.survived, ['id','repo','file','line','mutation','zone'])}</div>
  </details>` : ''}

  ${statusGroups.killed.length ? `
  <details>
    <summary>KILLED (${statusGroups.killed.length})</summary>
    <div class="table-scroll">${resultsTable(statusGroups.killed, ['id','repo','file','line','mutation','zone'])}</div>
  </details>` : ''}

  ${statusGroups.no_baseline.length ? `
  <details>
    <summary>NO_BASELINE (${statusGroups.no_baseline.length})</summary>
    <div class="table-scroll">${resultsTable(statusGroups.no_baseline, ['id','repo','file','line','mutation','zone'])}</div>
  </details>` : ''}

  ${statusGroups.inconclusive.length ? `
  <details open>
    <summary>INCONCLUSIVE (${statusGroups.inconclusive.length})</summary>
    <div class="table-scroll">${resultsTable(statusGroups.inconclusive, ['id','repo','file','line','mutation','zone'])}</div>
  </details>` : ''}

  ${statusGroups.historical_replay.length || statusGroups.review_ready.length ? `
  <details>
    <summary>Historical / Repair (${statusGroups.historical_replay.length + statusGroups.review_ready.length})</summary>
    <div class="table-scroll">${resultsTable([...statusGroups.historical_replay, ...statusGroups.review_ready], ['id','repo','fix','status','gate'])}</div>
  </details>` : ''}

  ${statusGroups.unstable.length || statusGroups.unsupported.length || statusGroups.interrupted_review.length || statusGroups.other.length ? `
  <details>
    <summary>Other (${statusGroups.unstable.length + statusGroups.unsupported.length + statusGroups.interrupted_review.length + statusGroups.other.length})</summary>
    <div class="table-scroll">${resultsTable([...statusGroups.unstable, ...statusGroups.unsupported, ...statusGroups.interrupted_review, ...statusGroups.other], ['id','repo','file','status','mutation','zone'])}</div>
  </details>` : ''}

  ${!results.length ? '<p class="muted">No results recorded yet.</p>' : ''}
</div>

</main>
<script>
const search=document.querySelector('#search')
const blocks=Array.from(document.querySelectorAll('details')).map(d=>({d,initial:d.open,rows:Array.from(d.querySelectorAll('tbody tr')).map(row=>[row,(row.textContent+' '+d.querySelector('summary').textContent).toLowerCase()])}))
search.addEventListener('input',()=>{
 const q=search.value.toLowerCase().trim()
 let count=0
 for(const {d,rows,initial} of blocks){
  let n=0
  for(const [row,label] of rows){
   row.hidden=!label.includes(q)
   if(!row.hidden)n++
  }
  count+=n
  d.hidden=q!==''&&!n
  d.open=q?n>0:initial
 }
 document.querySelector('#matches').textContent=q?count+' matches':''
})
</script>
</body>
</html>`

writeFileSync(join(outDir, 'index.html'), html)

console.log('Report written to', outDir)
console.log('  index.html  — HTML dashboard')
console.log('  summary.json — structured summary')
console.log()
console.log('Run state:', runState)
console.log('Jobs completed:', results.length, '/ queue:', queueTotal)
console.log('Active wall time:', fmtDuration(activeWallMs), '| Largest gap:', fmtDuration(largestGapMs))
console.log('8-hour flag:', eightHourFlag ? 'YES' : 'NO')
