import {test} from 'node:test'
import assert from 'node:assert/strict'
import {normalizeWitness} from '../src/continuous/normalize.ts'

const EXISTING = `import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sum} from './index.js'
test('existing suite',()=>{
  assert.equal(sum(1,2),3)
})
`

// --- Happy-path: redundant imports are stripped ---

test('strips all leading imports when every binding exists in existing',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('new test',()=>{
  assert.ok(true)
})
`
  const result = normalizeWitness(witness, EXISTING)
  assert.ok(!result.includes("import {test}"), 'should strip node:test import')
  assert.ok(!result.includes("import assert"), 'should strip assert import')
  assert.ok(result.includes("test('new test'"), 'should preserve test call')
})

test('strips only imports that are fully redundant, keeps novel ones',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sum} from './index.js'
test('uses sum',()=>{
  assert.equal(sum(2,3),5)
})
`
  // sum is in EXISTING, so all three imports are redundant
  const result = normalizeWitness(witness, EXISTING)
  assert.ok(!result.includes("import {test}"), 'node:test stripped')
  assert.ok(!result.includes("import assert"), 'assert stripped')
  assert.ok(!result.includes("import {sum}"), 'sum stripped')
  assert.ok(result.includes("test('uses sum'"), 'test call preserved')
})

test('preserves import when module is not in existing',()=>{
  const existing = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('t',()=>{ assert.ok(true) })
`
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sum} from './index.js'
test('with sum',()=>{
  assert.equal(sum(1,1),2)
})
`
  const result = normalizeWitness(witness, existing)
  // node:test and assert are redundant (exist in existing), but ./index.js is not
  assert.ok(!result.includes("import {test}"), 'node:test stripped')
  assert.ok(!result.includes("import assert"), 'assert stripped')
  assert.ok(result.includes("import {sum}"), 'sum import kept')
})

test('strips partial named import subset present in existing',()=>{
  // existing has {test} from node:test; witness imports {test} — subset, should strip
  const existing = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('t',()=>{ assert.ok(1) })
`
  const witness = `import {test} from 'node:test'
test('sub',()=>{ assert.ok(true) })
`
  const result = normalizeWitness(witness, existing)
  assert.ok(!result.includes("import {test}"), 'stripped')
  assert.ok(result.includes("test('sub'"), 'test preserved')
})

test('preserves body unchanged (no arbitrary changes)',()=>{
  const body = `test('check boundary',()=>{
  const x = 42
  assert.equal(x, 42)
  assert.ok(x > 0)
})`
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
${body}
`
  const result = normalizeWitness(witness, EXISTING)
  assert.ok(result.includes(body), 'test body must be preserved verbatim')
})

test('no-op when no leading imports',()=>{
  const witness = `test('bare',()=>{ assert.ok(true) })
`
  const result = normalizeWitness(witness, EXISTING)
  assert.equal(result, witness)
})

// --- Rejection cases ---

test('rejects import from disallowed module',()=>{
  const witness = `import {readFileSync} from 'node:fs'
test('bad',()=>{ assert.ok(readFileSync) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /disallowed module/)
})

test('rejects side-effect import',()=>{
  const witness = `import 'node:test'
test('side',()=>{ assert.ok(true) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /side-effect import/)
})

test('rejects alias mismatch: local name differs from imported name but binding not in existing',()=>{
  // existing has 'assert' default import, not a named {default as myAssert}
  const witness = `import {test} from 'node:test'
import {strictEqual as eq} from 'node:assert/strict'
test('alias',()=>{ eq(1,1) })
`
  // 'node:assert/strict' with importedName='strictEqual', localName='eq' is not in existing
  const result = normalizeWitness(witness, EXISTING)
  // node:test stripped, assert/strict with alias kept
  assert.ok(!result.includes("import {test}"), 'node:test stripped')
  assert.ok(result.includes('strictEqual as eq'), 'alias import kept')
})

test('rejects .skip in test body',()=>{
  const witness = `import {test} from 'node:test'
test.skip('skipped',()=>{ assert.ok(true) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /\.skip|\.only|disallowed/)
})

test('rejects .only in test body',()=>{
  const witness = `import {test} from 'node:test'
test.only('only',()=>{ assert.ok(true) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /\.skip|\.only|disallowed/)
})

test('rejects eval in test body',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('evil',()=>{ eval('1+1') })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /unsafe/)
})

test('rejects require in test body',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('req',()=>{ require('fs') })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /unsafe/)
})

test('rejects process in test body',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('proc',()=>{ process.exit(0) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /unsafe/)
})

test('rejects multiple top-level test() calls',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('one',()=>{ assert.ok(true) })
test('two',()=>{ assert.ok(true) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /exactly one/)
})

test('rejects zero top-level test() calls',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /exactly one/)
})

test('rejects extra top-level variable declaration',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
const x = 1
test('extra',()=>{ assert.equal(x,1) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /disallowed top-level/)
})

test('rejects dynamic import in test body',()=>{
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('dyn',async()=>{ const m = await import('./index.js'); assert.ok(m) })
`
  assert.throws(()=>normalizeWitness(witness, EXISTING), /dynamic import/)
})

test('stops stripping at first non-redundant import, keeps subsequent imports',()=>{
  const existing = `import {test} from 'node:test'
test('t',()=>{ assert.ok(true) })
`
  // assert is NOT in existing, so second import must stay (and block stripping of further ones)
  const witness = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('t2',()=>{ assert.ok(true) })
`
  const result = normalizeWitness(witness, existing)
  assert.ok(!result.includes("import {test}"), 'first import stripped')
  assert.ok(result.includes("import assert"), 'second import kept')
})

test('handles default import matching correctly',()=>{
  // existing uses default import: import assert from 'node:assert/strict'
  // witness uses same default import — should strip
  const existing = `import {test} from 'node:test'
import assert from 'node:assert/strict'
test('t',()=>{ assert.ok(true) })
`
  const witness = `import assert from 'node:assert/strict'
test('t2',()=>{ assert.equal(1,1) })
`
  const result = normalizeWitness(witness, existing)
  assert.ok(!result.includes("import assert"), 'default import stripped')
  assert.ok(result.includes("test('t2'"), 'test preserved')
})

test('allows a comment about computed results',()=>{const text="test('result',()=>{ // evaluate input\n assert.equal(1,1) })";assert.equal(normalizeWitness(text,''),text)})
