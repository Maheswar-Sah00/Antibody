import test from 'node:test'
import assert from 'node:assert/strict'
import {signature} from '../src/continuous/signature.ts'

// ── AVA-style TAP fixtures ──────────────────────────────────────────────────

const avaFail = `TAP version 13
1..2
ok 1 - first test
not ok 2 - second test
  ---
  name: AssertionError
  assertion: t.is()
  details: |-
    actual:   3
    expected: 4
  message: 3 is not 4
  at: test.js:5:3
  ...
1 test failed
1 test passed
`

const avaFailDifferentValues = `TAP version 13
1..2
ok 1 - first test
not ok 2 - second test
  ---
  name: AssertionError
  assertion: t.is()
  details: |-
    actual:   99
    expected: 4
  message: 99 is not 4
  at: test.js:5:3
  ...
1 test failed
1 test passed
`

const avaFailNoDetails = `TAP version 13
1..1
not ok 1 - second test
  ---
  name: AssertionError
  ...
1 test failed
`

// ── node:test-style TAP fixtures ────────────────────────────────────────────

const nodeTestFail = `TAP version 13
# Subtest: bad assertion
not ok 1 - bad assertion
  ---
  name: AssertionError
  code: ERR_ASSERTION
  actual: 2
  expected: 1
  operator: strictEqual
  ...
1..1
# tests 1
# pass 0
# fail 1
`

const nodeTestFailDifferentActual = `TAP version 13
# Subtest: bad assertion
not ok 1 - bad assertion
  ---
  name: AssertionError
  code: ERR_ASSERTION
  actual: 99
  expected: 1
  operator: strictEqual
  ...
1..1
# tests 1
# pass 0
# fail 1
`

const nodeTestFailSameNameDifferentValues = `TAP version 13
# Subtest: bad assertion
not ok 1 - bad assertion
  ---
  name: AssertionError
  code: ERR_ASSERTION
  actual: 42
  expected: 7
  operator: strictEqual
  ...
1..1
# tests 1
# pass 0
# fail 1
`

const nodeTestPass = `TAP version 13
# Subtest: addition works
ok 1 - addition works
1..1
# tests 1
# pass 1
# fail 0
`

const multipleFailures = `TAP version 13
1..3
ok 1 - passes
not ok 2 - first failure
  ---
  name: AssertionError
  code: ERR_ASSERTION
  actual: 10
  expected: 20
  ...
not ok 3 - second failure
  ---
  name: AssertionError
  code: ERR_ASSERTION
  actual: hello
  expected: world
  ...
# tests 3
# pass 1
# fail 2
`

const skipAndTodo = `TAP version 13
1..3
ok 1 - real test
ok 2 - skipped test # skip reason
not ok 3 - another skip # skip
# tests 2
# pass 2
# fail 0
`

const noFailures = `TAP version 13
1..2
ok 1 - first test
ok 2 - second test
2 tests passed
`

const emptyTap = ``

// ── Tests ───────────────────────────────────────────────────────────────────

test('returns null for empty string', () => {
  assert.equal(signature(''), null)
})

test('returns null for null-like input', () => {
  // @ts-expect-error testing invalid input
  assert.equal(signature(null), null)
})

test('returns null for passing TAP output', () => {
  assert.equal(signature(nodeTestPass), null)
})

test('returns null for all-passing TAP output (no failures)', () => {
  assert.equal(signature(noFailures), null)
})

test('returns null for empty TAP string', () => {
  assert.equal(signature(emptyTap), null)
})

test('returns a string hash for node:test failure with actual/expected', () => {
  const result = signature(nodeTestFail)
  assert.ok(result !== null, 'expected a hash')
  assert.equal(typeof result, 'string')
  assert.ok(result.length > 0)
})

test('returns a hex string (valid SHA-256)', () => {
  const result = signature(nodeTestFail)
  assert.ok(result !== null)
  assert.match(result!, /^[0-9a-f]{64}$/)
})

test('different actual values produce different hashes for same test name', () => {
  const hash1 = signature(nodeTestFail)
  const hash2 = signature(nodeTestFailDifferentActual)
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  assert.notEqual(hash1, hash2)
})

test('different actual/expected produce distinct hashes even for identical test names', () => {
  const hash1 = signature(nodeTestFail)        // actual:2, expected:1
  const hash2 = signature(nodeTestFailSameNameDifferentValues) // actual:42, expected:7
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  assert.notEqual(hash1, hash2, 'Different actual/expected must produce distinct hashes')
})

test('same TAP output always produces same hash (deterministic)', () => {
  const hash1 = signature(nodeTestFail)
  const hash2 = signature(nodeTestFail)
  assert.equal(hash1, hash2)
})

test('returns null for AVA failure with no actual/expected details', () => {
  const result = signature(avaFailNoDetails)
  assert.equal(result, null)
})

test('returns a hash for AVA failure with actual/expected in details block', () => {
  const result = signature(avaFail)
  assert.ok(result !== null, 'expected a hash for AVA failure')
  assert.match(result!, /^[0-9a-f]{64}$/)
})

test('different actual values in AVA format produce different hashes', () => {
  const hash1 = signature(avaFail)            // actual: 3
  const hash2 = signature(avaFailDifferentValues) // actual: 99
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  assert.notEqual(hash1, hash2, 'Different AVA actual values must produce distinct hashes')
})

test('skip directives are ignored and do not contribute to hash', () => {
  // Output with only skips should return null
  const result = signature(skipAndTodo)
  assert.equal(result, null)
})

test('multiple failures with differences are all included in hash', () => {
  const result = signature(multipleFailures)
  assert.ok(result !== null, 'expected a hash for multiple failures')
  assert.match(result!, /^[0-9a-f]{64}$/)
})

test('multi-failure hash differs from single-failure hash', () => {
  const single = signature(nodeTestFail)
  const multi = signature(multipleFailures)
  assert.ok(single !== null)
  assert.ok(multi !== null)
  assert.notEqual(single, multi)
})

test('timing lines do not affect hash (order/count independence)', () => {
  // Add a timing comment line to TAP and confirm hash is unchanged
  const withTiming = nodeTestFail + '# duration_ms 123\n'
  const hash1 = signature(nodeTestFail)
  const hash2 = signature(withTiming)
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  // Both should produce same hash since timing is not included
  assert.equal(hash1, hash2)
})

test('test number differences do not affect hash', () => {
  // Same assertion content, different "not ok N" numbers
  const tap1 = `TAP version 13
not ok 1 - my test
  ---
  code: ERR_ASSERTION
  actual: 5
  expected: 10
  ...
1..1
`
  const tap2 = `TAP version 13
not ok 42 - my test
  ---
  code: ERR_ASSERTION
  actual: 5
  expected: 10
  ...
1..42
`
  const hash1 = signature(tap1)
  const hash2 = signature(tap2)
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  assert.equal(hash1, hash2, 'test number must not affect hash')
})

test('path/stack lines do not affect hash', () => {
  const withStack = `TAP version 13
not ok 1 - my test
  ---
  code: ERR_ASSERTION
  actual: 5
  expected: 10
  at: /home/user/project/test.ts:42:5
  ...
1..1
`
  const withoutStack = `TAP version 13
not ok 1 - my test
  ---
  code: ERR_ASSERTION
  actual: 5
  expected: 10
  ...
1..1
`
  const hash1 = signature(withStack)
  const hash2 = signature(withoutStack)
  assert.ok(hash1 !== null)
  assert.ok(hash2 !== null)
  assert.equal(hash1, hash2, 'stack/path lines must not affect hash')
})

test('returns null for non-string input (number)', () => {
  // @ts-expect-error testing invalid input
  assert.equal(signature(42), null)
})
