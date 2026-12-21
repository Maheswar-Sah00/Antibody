import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {remember, prioritize} from '../src/continuous/memory.ts'

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'memory-test-'))
}

function cleanup(root: string): void {
  try { rmSync(root, {recursive: true}) } catch {}
}

const baseEntry = {
  repo: 'org/repo',
  sha: 'abc123',
  file: 'src/foo.ts',
  line: 42,
  kind: 'comparison',
  status: 'KILLED',
  zone: 'UTC',
  id: 'deadbeef01234567',
  tests: 10,
  duration: 500,
}

test('remember appends a record to memory.jsonl', async () => {
  const root = tmpRoot()
  try {
    await remember(root, baseEntry)
    const content = readFileSync(join(root, 'memory', 'memory.jsonl'), 'utf8')
    const lines = content.trim().split('\n')
    assert.equal(lines.length, 1)
    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.id, baseEntry.id)
    assert.equal(parsed.repo, baseEntry.repo)
    assert.equal(parsed.file, baseEntry.file)
    assert.equal(parsed.status, baseEntry.status)
  } finally {
    cleanup(root)
  }
})

test('remember is idempotent: second call with same id does not append', async () => {
  const root = tmpRoot()
  try {
    await remember(root, baseEntry)
    await remember(root, {...baseEntry, status: 'SURVIVED'})
    const content = readFileSync(join(root, 'memory', 'memory.jsonl'), 'utf8')
    const lines = content.trim().split('\n')
    assert.equal(lines.length, 1)
    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.status, 'KILLED') // first write wins
  } finally {
    cleanup(root)
  }
})

test('remember stores different ids as separate records', async () => {
  const root = tmpRoot()
  try {
    await remember(root, baseEntry)
    await remember(root, {...baseEntry, id: 'feedcafe01234567', line: 55})
    const content = readFileSync(join(root, 'memory', 'memory.jsonl'), 'utf8')
    const lines = content.trim().split('\n')
    assert.equal(lines.length, 2)
  } finally {
    cleanup(root)
  }
})

test('remember rejects absolute file paths', async () => {
  const root = tmpRoot()
  try {
    await assert.rejects(
      () => remember(root, {...baseEntry, id: 'abcd1234abcd1234', file: '/etc/passwd'}),
      /Absolute paths not allowed/
    )
  } finally {
    cleanup(root)
  }
})

test('remember rejects Windows absolute file paths', async () => {
  const root = tmpRoot()
  try {
    await assert.rejects(
      () => remember(root, {...baseEntry, id: 'abcd1234abcd1235', file: 'C:\\foo\\bar.ts'}),
      /Absolute paths not allowed/
    )
  } finally {
    cleanup(root)
  }
})

test('remember rejects invalid repo', async () => {
  const root = tmpRoot()
  try {
    await assert.rejects(
      () => remember(root, {...baseEntry, id: 'abcd1234abcd1236', repo: ''}),
      /Invalid repo/
    )
  } finally {
    cleanup(root)
  }
})

test('remember rejects invalid id', async () => {
  const root = tmpRoot()
  try {
    await assert.rejects(
      () => remember(root, {...baseEntry, id: 'bad id!'}),
      /Invalid id/
    )
  } finally {
    cleanup(root)
  }
})

test('remember does not store absolute paths or code in record', async () => {
  const root = tmpRoot()
  try {
    await remember(root, baseEntry)
    const content = readFileSync(join(root, 'memory', 'memory.jsonl'), 'utf8')
    // Should not contain the root path or any code snippets
    assert.ok(!content.includes(root))
  } finally {
    cleanup(root)
  }
})

// --- prioritize tests ---

type Row = {repo: string, mutant: {line: number, kind: string}, file: string, label: string}

function row(file: string, line: number, kind: string, label: string): Row {
  return {repo: 'org/repo', mutant: {line, kind}, file, label}
}

test('prioritize returns empty array for empty input', () => {
  const result = prioritize([], '/nonexistent/path/memory.jsonl')
  assert.deepEqual(result, [])
})

test('prioritize returns all rows when no memory file exists', () => {
  const rows = [row('a.ts', 1, 'comparison', 'A'), row('b.ts', 2, 'logical', 'B')]
  const result = prioritize(rows, '/nonexistent/path/memory.jsonl')
  assert.equal(result.length, 2)
  // order stable (no data = same priority)
  assert.equal(result[0].label, 'A')
  assert.equal(result[1].label, 'B')
})

test('prioritize puts SURVIVED areas first', () => {
  const root = tmpRoot()
  try {
    const memPath = join(root, 'memory.jsonl')
    // Write memory: file a.ts line 1 SURVIVED, file b.ts line 2 KILLED
    writeFileSync(memPath, [
      JSON.stringify({...baseEntry, file: 'a.ts', line: 1, kind: 'comparison', status: 'KILLED'}),
      JSON.stringify({...baseEntry, id: 'feedcafe01234567', file: 'b.ts', line: 2, kind: 'logical', status: 'SURVIVED'}),
    ].join('\n') + '\n')

    const rows = [
      row('a.ts', 1, 'comparison', 'killed-area'),
      row('b.ts', 2, 'logical', 'survived-area'),
    ]
    const result = prioritize(rows, memPath)
    assert.equal(result[0].label, 'survived-area')
    assert.equal(result[1].label, 'killed-area')
  } finally {
    cleanup(root)
  }
})

test('prioritize: no-data rows between SURVIVED and KILLED', () => {
  const root = tmpRoot()
  try {
    const memPath = join(root, 'memory.jsonl')
    writeFileSync(memPath, [
      JSON.stringify({...baseEntry, file: 'a.ts', line: 1, kind: 'comparison', status: 'SURVIVED'}),
      JSON.stringify({...baseEntry, id: 'feedcafe01234567', file: 'c.ts', line: 3, kind: 'logical', status: 'KILLED'}),
    ].join('\n') + '\n')

    const rows = [
      row('c.ts', 3, 'logical', 'killed'),
      row('b.ts', 2, 'boundary', 'no-data'),
      row('a.ts', 1, 'comparison', 'survived'),
    ]
    const result = prioritize(rows, memPath)
    assert.equal(result[0].label, 'survived')
    assert.equal(result[1].label, 'no-data')
    assert.equal(result[2].label, 'killed')
  } finally {
    cleanup(root)
  }
})

test('prioritize is stable: original order preserved within same priority', () => {
  const root = tmpRoot()
  try {
    const memPath = join(root, 'memory.jsonl')
    // All KILLED
    writeFileSync(memPath, [
      JSON.stringify({...baseEntry, file: 'a.ts', line: 1, kind: 'comparison', status: 'KILLED'}),
      JSON.stringify({...baseEntry, id: 'feedcafe01234567', file: 'b.ts', line: 2, kind: 'logical', status: 'KILLED'}),
    ].join('\n') + '\n')

    const rows = [
      row('a.ts', 1, 'comparison', 'first'),
      row('b.ts', 2, 'logical', 'second'),
    ]
    const result = prioritize(rows, memPath)
    assert.equal(result[0].label, 'first')
    assert.equal(result[1].label, 'second')
  } finally {
    cleanup(root)
  }
})

test('prioritize uses best status when multiple entries for same area', () => {
  const root = tmpRoot()
  try {
    const memPath = join(root, 'memory.jsonl')
    // Same area appears as KILLED then SURVIVED
    writeFileSync(memPath, [
      JSON.stringify({...baseEntry, file: 'a.ts', line: 1, kind: 'comparison', status: 'KILLED'}),
      JSON.stringify({...baseEntry, id: 'feedcafe01234567', file: 'a.ts', line: 1, kind: 'comparison', status: 'SURVIVED'}),
      JSON.stringify({...baseEntry, id: 'feed0000cafecafe', file: 'b.ts', line: 2, kind: 'logical', status: 'KILLED'}),
    ].join('\n') + '\n')

    const rows = [
      row('b.ts', 2, 'logical', 'killed'),
      row('a.ts', 1, 'comparison', 'survived-wins'),
    ]
    const result = prioritize(rows, memPath)
    assert.equal(result[0].label, 'survived-wins')
    assert.equal(result[1].label, 'killed')
  } finally {
    cleanup(root)
  }
})

test('prioritize handles malformed jsonl lines gracefully', () => {
  const root = tmpRoot()
  try {
    const memPath = join(root, 'memory.jsonl')
    writeFileSync(memPath,
      'not-json\n' +
      JSON.stringify({...baseEntry, file: 'a.ts', line: 1, kind: 'comparison', status: 'SURVIVED'}) + '\n'
    )
    const rows = [row('a.ts', 1, 'comparison', 'survived')]
    const result = prioritize(rows, memPath)
    assert.equal(result[0].label, 'survived')
  } finally {
    cleanup(root)
  }
})

test('priorities stay inside the originating repository',()=>{
 const root=tmpRoot()
 try{
  const path=join(root,'memory.jsonl')
  writeFileSync(path,JSON.stringify({...baseEntry,file:'index.js',line:1,kind:'comparison',status:'SURVIVED'}))
  const match=row('index.js',1,'comparison','same')
  const other={...match,repo:'another',label:'different'}
  assert.equal(prioritize([other,match],path)[0].label,'same')
 } finally {cleanup(root)}
})
