import {openSync,closeSync,appendFileSync,readFileSync,mkdirSync,existsSync} from 'node:fs'
import {join,dirname} from 'node:path'

export interface MemoryEntry {
  repo: string
  sha: string
  file: string
  line: number
  kind: string
  status: string
  zone: string
  id: string
  tests: number
  duration: number
}

function validateRepo(repo: string): void {
  if (!repo || typeof repo !== 'string' || !/^[A-Za-z0-9_.\-\/]+$/.test(repo)) {
    throw new Error(`Invalid repo: ${JSON.stringify(repo)}`)
  }
}

function validateFile(file: string): void {
  if (!file || typeof file !== 'string') {
    throw new Error(`Invalid file: ${JSON.stringify(file)}`)
  }
  // No absolute paths
  if (file.startsWith('/') || /^[A-Za-z]:[\\\/]/.test(file)) {
    throw new Error(`Absolute paths not allowed in file: ${JSON.stringify(file)}`)
  }
}

function validateId(id: string): void {
  if (!id || typeof id !== 'string' || !/^[A-Za-z0-9_\-]+$/.test(id)) {
    throw new Error(`Invalid id: ${JSON.stringify(id)}`)
  }
}

export async function remember(root: string, e: MemoryEntry): Promise<void> {
  validateRepo(e.repo)
  validateFile(e.file)
  validateId(e.id)

  const memDir = join(root, 'memory')
  mkdirSync(memDir, {recursive: true})

  const claimPath = join(memDir, 'claims', e.id)
  mkdirSync(dirname(claimPath), {recursive: true})

  // Try to claim this id atomically; if already claimed, skip (idempotent)
  let fd: number
  try {
    fd = openSync(claimPath, 'wx')
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return
    throw err
  }
  closeSync(fd)

  const jsonlPath = join(memDir, 'memory.jsonl')
  // Build entry without absolute paths or code
  const record: Record<string, unknown> = {
    id: e.id,
    repo: e.repo,
    sha: e.sha,
    file: e.file,
    line: e.line,
    kind: e.kind,
    status: e.status,
    zone: e.zone,
    tests: e.tests,
    duration: e.duration,
  }
  appendFileSync(jsonlPath, JSON.stringify(record) + '\n')
}

export function prioritize<T extends {repo: string, mutant: {line: number, kind: string}, file: string}>(
  rows: T[],
  memory: string
): T[] {
  if (!rows.length) return rows

  // Read prior jsonl if present
  const entries: MemoryEntry[] = []
  if (existsSync(memory)) {
    const content = readFileSync(memory, 'utf8')
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        entries.push(JSON.parse(trimmed) as MemoryEntry)
      } catch {
        // skip malformed lines
      }
    }
  }

  // Build a map: (file, line, kind) -> best status priority
  // SURVIVED = highest priority (0), no data (1), KILLED = lowest (2)
  const statusPriority = (s: string): number => {
    if (s === 'SURVIVED') return 0
    if (s === 'KILLED') return 2
    return 1
  }

  // For each (file, line, kind) track the best (lowest priority number = highest importance) status seen
  const areaKey = (repo: string, file: string, line: number, kind: string): string =>
    `${repo}\0${file}\0${line}\0${kind}`

  const bestStatus = new Map<string, number>()
  for (const entry of entries) {
    const key = areaKey(entry.repo,entry.file, entry.line, entry.kind)
    const p = statusPriority(entry.status)
    const existing = bestStatus.get(key)
    if (existing === undefined || p < existing) {
      bestStatus.set(key, p)
    }
  }

  // Assign priority to each row
  const rowPriority = (row: T): number => {
    const key = areaKey(row.repo,row.file, row.mutant.line, row.mutant.kind)
    return bestStatus.get(key) ?? 1 // no data = 1
  }

  // Stable sort: lower priority number = comes first
  const indexed = rows.map((row, i) => ({row, pri: rowPriority(row), i}))
  indexed.sort((a, b) => a.pri !== b.pri ? a.pri - b.pri : a.i - b.i)
  return indexed.map(x => x.row)
}
