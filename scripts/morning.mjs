/**
 * morning.mjs — Antibody morning shift report generator
 * Usage: node scripts/morning.mjs <SHIFT-UUID>
 * Writes morning.html inside runs/shift-v2/<UUID>/
 */

import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

// ── helpers ──────────────────────────────────────────────────────────────────

function esc(s) {
  if (s == null) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function tryJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null }
}

function tryJsonl(p) {
  if (!existsSync(p)) return []
  try {
    return readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter(Boolean)
  } catch { return [] }
}

function dur(ms) {
  if (ms == null || isNaN(ms)) return '—'
  if (ms < 1000) return ms + 'ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's'
  const m = Math.floor(ms / 60000)
  const s = Math.round((ms % 60000) / 1000)
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

function ts(epoch) {
  if (!epoch) return '—'
  return new Date(epoch).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}

function shortSha(sha) {
  if (!sha || typeof sha !== 'string') return ''
  return sha.slice(0, 10)
}

function sanitizeReport(r) {
 const check = p=>({count:p?.count,pass:p?.pass})
 const gate = (sha,sonar)=>({sha,gate:sonar?.gate,matched:Boolean(sha && sha===sonar?.analyzed)})
 return {state:r.state,before:check(r.history?.before),after:check(r.history?.after),
 siblings:r.results?.map(p=>({classification:p.classification,...gate(p.sha,p.sonar)})),
 attempts:r.attempts?.map(a=>gate(a.proposal?.sha,a.evaluation?.sonar))}
}

// ── main ─────────────────────────────────────────────────────────────────────

const shiftId = process.argv[2]
if (!shiftId || !/^[a-f0-9-]{36}$/.test(shiftId)) {
  console.error('Usage: node scripts/morning.mjs <SHIFT-UUID>')
  process.exit(1)
}

const shiftDir = resolve('runs', 'shift-v2', shiftId)
if (!existsSync(shiftDir)) {
  console.error('Shift directory not found:', shiftDir)
  process.exit(1)
}

const statusPath = join(shiftDir, 'status.json')
const eventsPath = join(shiftDir, 'events.jsonl')

const status = tryJson(statusPath) ?? {}
const events = tryJsonl(eventsPath)

// ── categorise tasks ──────────────────────────────────────────────────────────

const results = Array.isArray(status.results) ? status.results : []
const evidence = Array.isArray(status.evidence) ? status.evidence : []

// Collect report data for each evidence run
const enriched = results.map((r, i) => {
  const evId = r.evidenceId
  let report = null
  let isSeedRun = false // discovery.mjs runs are "seeded" experiments

  if (/^[a-f0-9-]{36}$/.test(evId)) {
    const rp = resolve('runs', evId, 'report.json')
    report = tryJson(rp)
    // Check events for this task to determine type
    const te = events.find(e => e.event === 'task_start' && e.taskId === r.taskId)
    // seeded = discovery workflow (has config.siblings in report)
    isSeedRun = !!(report && report.config && Array.isArray(report.config.siblings))
  }

  // Determine category from report state or pair classifications
  let mainState = null
  let pairResults = []

  if (report) {
    mainState = report.state // verdict state for live runs
    // Pair results for discovery runs
    if (Array.isArray(report.results)) {
      pairResults = report.results
    }
  }

  return { ...r, report, isSeedRun, mainState, pairResults }
})

// Classify each run for aggregation
function classifyRun(e) {
  if (!e.report) return 'unknown'
  if (e.isSeedRun) {
    // Discovery run — aggregate pair classifications
    const classes = e.pairResults.map(p => p.classification)
    if (classes.includes('CONFIRMED')) return 'confirmed'
    if (classes.includes('CLEAN')) return 'clean'
    if (classes.includes('INCONCLUSIVE')) return 'inconclusive'
    return 'unknown'
  }
  // Live main.ts run — use verdict state
  const s = e.mainState
  if(s==='NOT_REPRODUCED')return 'clean'
  if (s === 'REVIEW_READY') return 'reviewable'
  if (s === 'INCONCLUSIVE' || s === 'REJECTED' || s === 'UNVERIFIED') return 'inconclusive'
  return 'unknown'
}

const counts = { confirmed: 0, clean: 0, inconclusive: 0, reviewable: 0, unknown: 0 }
for (const e of enriched) {
  counts[classifyRun(e)] = (counts[classifyRun(e)] || 0) + 1
}

// Heartbeat events for gap analysis
const heartbeats = events.filter(e => e.event === 'heartbeat')
const suspensions = events.filter(e => e.event === 'suspension_detected')

// Timeline events (task boundaries)
const timelineEvents = events.filter(e =>
  ['shift_started', 'task_start', 'task_finish', 'heartbeat', 'suspension_detected', 'shift_completed'].includes(e.event)
)

// ── generate sanitized JSON for download ─────────────────────────────────────

const downloadData = {
  shiftId,
  generated: new Date().toISOString(),
  status: {
    start: status.start,
    end: status.end,
    smoke: status.smoke,
    taskCount: status.taskCount,
    completedCount: status.completedCount,
    heartbeats: status.heartbeats,
    suspensions: status.suspensions,
    elapsedMs: status.elapsedMs
  },
  summary: counts,
  tasks: enriched.map(e => ({
    taskIndex: e.taskIndex,
    label: e.label,
    status: e.status,
    durationMs: e.durationMs,
    evidenceId: e.evidenceId,
    classification: classifyRun(e),
    state: e.mainState,
    pairCount: e.pairResults.length
  })),
  reports: enriched
    .filter(e => e.report)
    .map(e => ({ evidenceId: e.evidenceId, report: sanitizeReport(e.report) }))
}

const downloadJson = JSON.stringify(downloadData, null, 2)
const downloadB64 = Buffer.from(downloadJson, 'utf8').toString('base64')

// ── build HTML ────────────────────────────────────────────────────────────────

function statusBadge(s) {
  const map = {
    success: ['#22c55e', '✓'],
    failure: ['#ef4444', '✗'],
    running: ['#f59e0b', '⟳'],
    unknown: ['#6b7280', '?']
  }
  const [bg, icon] = map[s] || map.unknown
  return `<span class="badge" style="background:${bg}">${icon} ${esc(s)}</span>`
}

function classBadge(c) {
  const map = {
    confirmed: ['#dc2626', 'CONFIRMED'],
    clean: ['#16a34a', 'NO MATCH'],
    inconclusive: ['#6b7280', 'INCONCLUSIVE'],
    reviewable: ['#7c3aed', 'REVIEW_READY'],
    unknown: ['#9ca3af', '—']
  }
  const [bg, label] = map[c] || map.unknown
  return `<span class="badge" style="background:${bg}">${label}</span>`
}

function stateBadge(s) {
  const map = {
    REVIEW_READY: '#7c3aed',
    INCONCLUSIVE: '#6b7280',
    NOT_REPRODUCED: '#6b7280',
    REJECTED: '#dc2626',
    UNVERIFIED: '#f59e0b',
    CONFIRMED: '#dc2626',
    CLEAN: '#16a34a'
  }
  const bg = map[s] || '#9ca3af'
  return `<span class="badge" style="background:${bg}">${esc(s || '—')}</span>`
}

function renderHeartbeatGaps() {
  if (heartbeats.length < 2) return '<p class="muted">Insufficient heartbeat data.</p>'
  const gaps = []
  for (let i = 1; i < heartbeats.length; i++) {
    const g = heartbeats[i].time - heartbeats[i - 1].time
    gaps.push({ at: heartbeats[i].at, gapMs: g, isSuspension: g > 100000 })
  }
  const maxGap = Math.max(...gaps.map(g => g.gapMs))
  const rows = gaps.map(g => {
    const pct = Math.min((g.gapMs / Math.max(maxGap, 1)) * 100, 100)
    const col = g.isSuspension ? '#ef4444' : g.gapMs > 45000 ? '#f59e0b' : '#22c55e'
    return `<tr class="${g.isSuspension ? 'susp-row' : ''}">
      <td>${esc(g.at ? g.at.toString().slice(0, 23) : '')}</td>
      <td><div class="gap-bar"><div style="width:${pct.toFixed(1)}%;background:${col}"></div></div></td>
      <td style="color:${col}">${dur(g.gapMs)}${g.isSuspension ? ' ⚠' : ''}</td>
    </tr>`
  }).join('')
  return `<table class="hb-table"><thead><tr><th>At</th><th>Gap</th><th>Duration</th></tr></thead><tbody>${rows}</tbody></table>`
}

function renderTimeline() {
  if (!timelineEvents.length) return '<p class="muted">No timeline events.</p>'
  const shiftStart = status.start || (timelineEvents[0]?.time ?? Date.now())
  const shiftEnd = status.end || Date.now()
  const span = Math.max(shiftEnd - shiftStart, 1)

  const items = timelineEvents.map(e => {
    const left = ((e.time - shiftStart) / span * 100).toFixed(2)
    const colMap = {
      shift_started: '#3b82f6',
      shift_completed: '#3b82f6',
      task_start: '#22c55e',
      task_finish: e.state === 'success' ? '#22c55e' : '#ef4444',
      heartbeat: '#6b7280',
      suspension_detected: '#ef4444'
    }
    const col = colMap[e.event] || '#9ca3af'
    const label = e.event === 'task_start' ? esc(e.label || `task ${e.taskIndex}`)
      : e.event === 'task_finish' ? esc(`✓ ${e.label || ''}`)
      : e.event === 'suspension_detected' ? '⚠ suspension'
      : esc(e.event)
    return `<div class="tl-event" style="left:${left}%;border-color:${col}" title="${esc(e.at)} — ${label}">
      <div class="tl-dot" style="background:${col}"></div>
      <div class="tl-label">${label}</div>
    </div>`
  }).join('')

  return `<div class="timeline">${items}</div>
  <div class="tl-axis">
    <span>${ts(shiftStart)}</span>
    <span>${ts(shiftEnd)}</span>
  </div>`
}

function renderPairResults(pairs) {
  if (!pairs || !pairs.length) return ''
  const rows = pairs.map((p, i) => {
    const cls = (p.classification || 'INCONCLUSIVE').toLowerCase()
    const bgMap = { confirmed: '#fef2f2', clean: '#f0fdf4', inconclusive: '#f9fafb' }
    const bg = bgMap[cls] || '#f9fafb'
    const checksHtml = Array.isArray(p.checks) && p.checks.length
      ? p.checks.map((c, ci) => `<span class="check-pill ${c.pass ? 'pass' : 'fail'}">${ci === 0 ? 'A' : 'B'}: ${c.pass ? 'pass' : 'fail'} (${c.count ?? 0} tests)</span>`).join(' ')
      : ''
    const sha = p.sha ? `<code class="sha">${esc(p.sha)}</code>` : ''
    const sonarGate = p.sonar?.gate ? `<span class="gate gate-${esc(p.sonar.gate.toLowerCase())}">${esc(p.sonar.gate)}</span>` : ''
    return `<tr style="background:${bg}">
      <td><code class="sibling">${esc(p.sibling)}</code></td>
      <td>${stateBadge(p.classification)}</td>
      <td>${checksHtml}</td>
      <td>${sha}${sonarGate}</td>
      <td class="muted">${p.error?'Needs review':''}</td>
    </tr>`
  }).join('')
  return `<table class="pair-table"><thead><tr><th>Sibling</th><th>Class</th><th>Checks</th><th>SHA / Gate</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>`
}

function renderEvidenceCard(e, idx) {
  const cls = classifyRun(e)
  const domId = `ev-${e.taskIndex}-${idx}`
  const report = e.report
  const hasReport = !!report

  // Seeded vs historical label
  const expType = e.isSeedRun ? 'discovery' : 'live'

  // Active vs wall time
  const wallTime = e.durationMs != null ? dur(e.durationMs) : '—'
  const activeTime = (() => {
    if (!report || !report.investigation) return null
    // No explicit active time in schema — show wallTime
    return null
  })()

  // For reviewable runs: show SHA and gate
  let reviewInfo = ''
  if (!e.isSeedRun && report && report.state === 'REVIEW_READY') {
    const best = Array.isArray(report.attempts) && report.attempts.length
      ? report.attempts.filter(a => !a.proposal?.skipped).at(-1)
      : null
    if (best?.proposal?.sha) {
      const gate = best.evaluation?.sonar?.gate || '—'
      const gateCol = gate === 'OK' ? '#16a34a' : '#ef4444'
      reviewInfo = `<div class="review-info">
        SHA: <code class="sha">${esc(best.proposal.sha)}</code>
        &nbsp; Gate: <span style="color:${gateCol};font-weight:600">${esc(gate)}</span>
      </div>`
    }
  }

  // Pair results for discovery runs
  const pairsHtml = e.isSeedRun && e.pairResults.length
    ? renderPairResults(e.pairResults)
    : ''

  // Attempts summary for live runs
  let attemptsHtml = ''
  if (!e.isSeedRun && report && Array.isArray(report.attempts)) {
    const ats = report.attempts.filter(a => !a.proposal?.skipped)
    if (ats.length) {
      attemptsHtml = '<div class="attempts">' + ats.map(a => {
        const acc = a.evaluation?.accepted
        const col = acc ? '#16a34a' : '#ef4444'
        return `<span style="color:${col};font-size:.85em">Attempt ${a.n}: ${acc ? '✓ accepted' : '✗ rejected'}</span>`
      }).join('  ') + '</div>'
    }
  }

  // Config info
  let configInfo = ''
  if (report?.config) {
    const cfg = report.config
    const fix = cfg.fix || cfg.fixed || ''
    const target = cfg.target || ''
    const file = cfg.file || ''
    configInfo = `<div class="config-info">
      ${fix ? `fix: <code class="sha">${esc(shortSha(fix))}</code>` : ''}
      ${target ? `target: <code class="sha">${esc(shortSha(target))}</code>` : ''}
      ${file ? `file: <code>${esc(file)}</code>` : ''}
    </div>`
  }

  const headerCls = `card-header cls-${cls}`

  return `<div class="evidence-card" data-cls="${cls}" data-type="${expType}" data-state="${esc(e.mainState || '')}">
  <div class="${headerCls}" onclick="toggleCard('${domId}')">
    <span class="card-idx">#${idx + 1}</span>
    <span class="card-label">${esc(e.label || `task ${e.taskIndex}`)}</span>
    <span class="card-badges">
      ${classBadge(cls)}
      ${statusBadge(e.status || 'unknown')}
      <span class="badge badge-type">${expType}</span>
    </span>
    <span class="card-meta">${wallTime}</span>
    <span class="card-toggle" id="tog-${domId}">▶</span>
  </div>
  <div class="card-body" id="${domId}" style="display:none">
    ${configInfo}
    ${reviewInfo}
    ${attemptsHtml}
    ${!hasReport ? '<p class="muted">No report artifact found.</p>' : ''}
    ${pairsHtml}
    ${!e.isSeedRun && report ? `<div class="state-row">State: ${stateBadge(report.state)}</div>` : ''}
    ${e.evidenceId ? `<div class="evid-row muted">Evidence ID: <code>${esc(e.evidenceId)}</code></div>` : ''}
  </div>
</div>`
}

// Split enriched into seeded (discovery) and historical (live)
const seeded = enriched.filter(e => e.isSeedRun)
const historical = enriched.filter(e => !e.isSeedRun)

function renderSection(title, items, startIdx) {
  if (!items.length) return `<section class="exp-section"><h2>${title}</h2><p class="muted">None.</p></section>`
  const cards = items.map((e, i) => renderEvidenceCard(e, startIdx + i)).join('\n')
  return `<section class="exp-section"><h2>${title} <span class="count">${items.length}</span></h2>${cards}</section>`
}

// ── assemble HTML ─────────────────────────────────────────────────────────────

const shiftComplete = !!status.end
const shiftDur = status.elapsedMs != null ? dur(status.elapsedMs) : (status.end && status.start ? dur(status.end - status.start) : '(running…)')
const activeMs=results.reduce((n,r)=>n+r.durationMs,0)
const pairs=enriched.flatMap(e=>e.pairResults)
const summaryRows = [
  ['Shift ID', `<code>${esc(shiftId)}</code>`],
  ['Status', shiftComplete ? '<span style="color:#22c55e">✓ Complete</span>' : '<span style="color:#f59e0b">⟳ Running / Partial</span>'],
  ['Smoke mode', status.smoke ? 'Yes' : 'No'],
  ['Tasks', `${status.completedCount ?? 0} / ${status.taskCount ?? results.length}`],
  ['Wall time', shiftDur],
  ['Time in completed jobs',dur(activeMs)],
  ['Scheduled wait',status.elapsedMs?dur(status.elapsedMs-activeMs):'Pending'],
  ['Seeded siblings confirmed',pairs.filter(p=>p.classification==='CONFIRMED').length],
  ['Clean controls',pairs.filter(p=>p.classification==='CLEAN').length],
  ['Verified seed repairs',pairs.filter(p=>p.repaired&&p.sha===p.sonar?.analyzed&&p.sonar?.gate==='OK').length],
  ['Heartbeats', status.heartbeats ?? heartbeats.length],
  ['Suspensions', status.suspensions ?? suspensions.length],
  ['Started', ts(status.start)],
  ['Ended', ts(status.end)]
].map(([k, v]) => `<tr><td class="meta-key">${esc(k)}</td><td>${v}</td></tr>`).join('')

const aggRows = [
  ['Seeded matches', counts.confirmed, '#dc2626'],
  ['No match', counts.clean, '#16a34a'],
  ['Inconclusive', counts.inconclusive, '#6b7280'],
  ['Historical patches', counts.reviewable, '#7c3aed'],
  ['No artifact', counts.unknown, '#9ca3af']
].map(([k, v, c]) => `<tr><td style="color:${c};font-weight:600">${k}</td><td style="font-weight:700;font-size:1.1em">${v}</td></tr>`).join('')

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Morning Report — Shift ${esc(shiftId.slice(0, 8))}</title>
<style>
  *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
  :root{
    --bg:#0f172a;--surface:#1e293b;--surface2:#334155;--border:#475569;
    --text:#f1f5f9;--muted:#94a3b8;--accent:#3b82f6;
    --radius:8px;--font:'Segoe UI',system-ui,sans-serif
  }
  body{background:var(--bg);color:var(--text);font-family:var(--font);font-size:14px;line-height:1.6;padding:0}
  a{color:var(--accent);text-decoration:none}
  h1{font-size:1.6rem;font-weight:700;margin-bottom:.25rem}
  h2{font-size:1.1rem;font-weight:600;margin:1.5rem 0 .75rem;color:var(--accent)}
  h3{font-size:.95rem;font-weight:600;margin:.75rem 0 .5rem}
  code{font-family:'Cascadia Code','Consolas',monospace;font-size:.85em;background:#0f172a;padding:.1em .35em;border-radius:4px}
  .sha{overflow-wrap:anywhere;color:#fbbf24}
  .sibling{color:#818cf8}
  header{background:var(--surface);border-bottom:1px solid var(--border);padding:1rem 1.5rem;display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
  .header-title{flex:1}
  .header-sub{font-size:.8rem;color:var(--muted);margin-top:.1rem}
  .header-actions{display:flex;gap:.5rem;align-items:center}
  .btn{background:var(--accent);color:#fff;border:none;border-radius:var(--radius);padding:.4rem .9rem;cursor:pointer;font-size:.85rem;font-weight:600;text-decoration:none;display:inline-block}
  .btn:hover{opacity:.85}
  .btn-dl{background:#334155}
  main{max-width:1100px;margin:0 auto;padding:1.5rem}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:1rem;margin-bottom:1.5rem}
  @media(max-width:640px){.grid2{grid-template-columns:1fr}}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1rem}
  table{width:100%;border-collapse:collapse;font-size:.85rem}
  th{text-align:left;padding:.35rem .6rem;color:var(--muted);font-weight:600;border-bottom:1px solid var(--border)}
  td{padding:.35rem .6rem;border-bottom:1px solid #1e293b;vertical-align:top}
  .meta-key{color:var(--muted);white-space:nowrap;width:11rem}
  .badge{display:inline-flex;align-items:center;gap:.25rem;padding:.15rem .5rem;border-radius:4px;font-size:.75rem;font-weight:700;color:#fff}
  .badge-type{background:#334155;color:var(--muted)}
  .gate-ok{color:#22c55e;font-weight:700}
  .gate{font-weight:700;font-size:.8rem;padding:.1rem .3rem;border-radius:3px;background:#1e293b}
  .gate-ok{color:#22c55e}.gate-error,.gate-warn{color:#ef4444}
  .muted{color:var(--muted);font-size:.82rem}
  .filter-bar{display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:1rem;align-items:center}
  .filter-btn{background:var(--surface2);color:var(--text);border:1px solid var(--border);border-radius:20px;padding:.25rem .75rem;cursor:pointer;font-size:.8rem;font-weight:600;transition:all .15s}
  .filter-btn.active{background:var(--accent);border-color:var(--accent);color:#fff}
  .filter-label{color:var(--muted);font-size:.8rem}
  .evidence-card{border:1px solid var(--border);border-radius:var(--radius);margin-bottom:.6rem;overflow:hidden}
  .card-header{display:flex;align-items:center;gap:.6rem;padding:.6rem .9rem;cursor:pointer;background:var(--surface);flex-wrap:wrap}
  .card-header:hover{background:var(--surface2)}
  .cls-confirmed .card-header{border-left:4px solid #dc2626}
  .cls-clean .card-header{border-left:4px solid #16a34a}
  .cls-inconclusive .card-header{border-left:4px solid #6b7280}
  .cls-reviewable .card-header{border-left:4px solid #7c3aed}
  .cls-unknown .card-header{border-left:4px solid #374151}
  .card-idx{color:var(--muted);font-size:.8rem;min-width:2rem}
  .card-label{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .card-badges{display:flex;gap:.3rem;flex-wrap:wrap}
  .card-meta{color:var(--muted);font-size:.8rem;white-space:nowrap}
  .card-toggle{color:var(--muted);font-size:.7rem;transition:transform .15s}
  .card-body{background:#0f172a;padding:1rem;border-top:1px solid var(--border)}
  .config-info{font-size:.82rem;color:var(--muted);margin-bottom:.5rem;display:flex;gap:.75rem;flex-wrap:wrap}
  .review-info{background:#1e1b4b;border:1px solid #4c1d95;border-radius:5px;padding:.5rem .75rem;margin:.5rem 0;font-size:.85rem}
  .attempts{margin:.5rem 0;display:flex;gap:1rem}
  .state-row{margin:.5rem 0}
  .evid-row{margin-top:.5rem}
  .pair-table{margin:.75rem 0;font-size:.82rem}
  .pair-table td,.pair-table th{padding:.3rem .5rem}
  .check-pill{display:inline-block;padding:.05rem .4rem;border-radius:3px;font-size:.75rem;margin-right:.2rem}
  .check-pill.pass{background:#14532d;color:#bbf7d0}
  .check-pill.fail{background:#450a0a;color:#fecaca}
  .gap-bar{background:#1e293b;border-radius:3px;height:12px;overflow:hidden;min-width:60px;width:120px}
  .gap-bar div{height:100%;border-radius:3px}
  .hb-table{margin:.5rem 0}
  .hb-table td{padding:.25rem .5rem}
  .susp-row{background:#450a0a}
  .timeline{position:relative;height:60px;background:var(--surface);border-radius:var(--radius);overflow:hidden;margin-bottom:.5rem;border:1px solid var(--border)}
  .tl-event{position:absolute;top:0;height:100%;border-left:1px solid;display:flex;flex-direction:column;align-items:flex-start}
  .tl-dot{width:8px;height:8px;border-radius:50%;margin:4px 0 0 -4px}
  .tl-label{font-size:.6rem;color:var(--muted);white-space:nowrap;overflow:hidden;max-width:60px;text-overflow:ellipsis;padding-left:3px}
  .tl-axis{display:flex;justify-content:space-between;font-size:.72rem;color:var(--muted);margin-bottom:1rem}
  .exp-section{margin-bottom:2rem}
  .count{background:var(--surface2);color:var(--muted);border-radius:12px;padding:.05rem .5rem;font-size:.8rem;font-weight:600;margin-left:.4rem}
  .agg-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1rem}
  .agg-card table td{padding:.3rem .6rem}
  hr{border:none;border-top:1px solid var(--border);margin:1.5rem 0}
  .hidden{display:none!important}
</style>
</head>
<body>

<header>
  <div class="header-title">
    <h1>🧬 Antibody Morning Report</h1>
    <div class="header-sub">Shift ${esc(shiftId)} &nbsp;·&nbsp; Generated ${new Date().toUTCString()}</div>
  </div>
  <div class="header-actions">
    <a class="btn btn-dl" id="dl-btn" href="#" download="shift-${esc(shiftId.slice(0,8))}-report.json">⬇ Download JSON</a>
  </div>
</header>

<main>

<div class="grid2">
  <div class="card">
    <h3>Shift Metadata</h3>
    <table><tbody>${summaryRows}</tbody></table>
  </div>
  <div class="agg-card">
    <h3>Job outcomes</h3>
    <table><tbody>${aggRows}</tbody></table>
  </div>
</div>

<div class="card" style="margin-bottom:1.5rem">
  <h3>Timeline</h3>
  ${renderTimeline()}
</div>

<div class="card" style="margin-bottom:1.5rem">
  <h3>Heartbeat Gaps</h3>
  ${renderHeartbeatGaps()}
</div>

<hr>

<div class="filter-bar">
  <span class="filter-label">Filter:</span>
  <button class="filter-btn active" onclick="setFilter('all',this)">All (${enriched.length})</button>
  <button class="filter-btn" onclick="setFilter('confirmed',this)">Confirmed (${counts.confirmed})</button>
  <button class="filter-btn" onclick="setFilter('clean',this)">No match (${counts.clean})</button>
  <button class="filter-btn" onclick="setFilter('inconclusive',this)">Inconclusive (${counts.inconclusive})</button>
  <button class="filter-btn" onclick="setFilter('reviewable',this)">Reviewable (${counts.reviewable})</button>
  <button class="filter-btn" onclick="setFilter('discovery',this)" data-kind="type">Discovery</button>
  <button class="filter-btn" onclick="setFilter('live',this)" data-kind="type">Live</button>
</div>

<div id="evidence-panels">
  ${renderSection('Seeded / Discovery Experiments', seeded, 0)}
  ${renderSection('Historical / Live Runs', historical, seeded.length)}
</div>

</main>

<script>
(function(){
  // Set up download link
  var b64 = ${JSON.stringify(downloadB64)};
  var link = document.getElementById('dl-btn');
  link.href = 'data:application/json;base64,' + b64;

  // Filter logic
  var currentFilter = 'all';
  var currentKind = 'all';

  window.setFilter = function(f, btn) {
    var isKind = btn && btn.dataset.kind === 'type';
    if (isKind) {
      currentKind = currentKind === f ? 'all' : f;
    } else {
      currentFilter = f; if(f==='all')currentKind='all';
    }
    // Update button states
    document.querySelectorAll('.filter-btn').forEach(function(b) {
      var active = false;
      if (b.dataset.kind === 'type') {
        active = currentKind !== 'all' && b.textContent.toLowerCase().includes(currentKind);
      } else {
        var fb = b.getAttribute('onclick').match(/setFilter\\('([^']+)'/);
        active = fb && fb[1] === currentFilter;
      }
      b.classList.toggle('active', active);
    });
    applyFilter();
  };

  function applyFilter() {
    var cards = document.querySelectorAll('.evidence-card');
    cards.forEach(function(c) {
      var cls = c.dataset.cls;
      var type = c.dataset.type;
      var clsMatch = currentFilter === 'all' || cls === currentFilter;
      var kindMatch = currentKind === 'all' || type === currentKind;
      c.classList.toggle('hidden', !(clsMatch && kindMatch));
    });
    // Hide section headers if all cards hidden
    document.querySelectorAll('.exp-section').forEach(function(s) {
      var visible = Array.from(s.querySelectorAll('.evidence-card')).some(function(c) {
        return !c.classList.contains('hidden');
      });
      s.classList.toggle('hidden', !visible);
    });
  }

  // Activate "all" filter initially
  document.querySelectorAll('.filter-btn').forEach(function(b) {
    var fb = b.getAttribute('onclick')?.match(/setFilter\\('([^']+)'/);
    b.classList.toggle('active', fb && fb[1] === 'all');
  });

  // Card toggle
  window.toggleCard = function(id) {
    var body = document.getElementById(id);
    var tog = document.getElementById('tog-' + id);
    if (!body) return;
    var open = body.style.display !== 'none';
    body.style.display = open ? 'none' : 'block';
    if (tog) tog.style.transform = open ? '' : 'rotate(90deg)';
  };
})();
</script>
</body>
</html>`

// ── write output ──────────────────────────────────────────────────────────────

const outPath = join(shiftDir, 'morning.html')
writeFileSync(outPath, html, 'utf8')
console.log('Written:', outPath)
