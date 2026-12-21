import test from 'node:test'
import assert from 'node:assert/strict'
import {parseTap} from '../src/continuous/probe.ts'

// node:test style TAP output
const nodeTestPass=`TAP version 13
# Subtest: addition works
ok 1 - addition works
# Subtest: subtraction works
ok 2 - subtraction works
1..2
# tests 2
# pass 2
# fail 0
`

const nodeTestFail=`TAP version 13
# Subtest: addition works
ok 1 - addition works
# Subtest: bad assertion
not ok 2 - bad assertion
  ---
  name: AssertionError
  expected: 1
  actual: 2
  ...
1..2
# tests 2
# pass 1
# fail 1
`

const nodeTestSyntaxError=`TAP version 13
not ok 1 - test file
  ---
  name: SyntaxError
  message: Unexpected token
  ...
1..1
# tests 0
# pass 0
# fail 1
`

// vitest TAP output
const vitestPass=`TAP version 13
1..3
ok 1 - sum > adds two numbers
ok 2 - sum > adds three numbers
ok 3 - multiply > basic
`

const vitestFail=`TAP version 13
1..2
ok 1 - sum > adds two numbers
not ok 2 - multiply > wrong result
  ---
  AssertionError: expected 4 to equal 6
  actual: 4
  expected: 6
  ...
`

// mocha-tap style
const mochaPass=`TAP version 13
1..2
ok 1 my suite passes first test
ok 2 my suite passes second test
# tests 2
# pass 2
`

const mochaFail=`TAP version 13
1..2
ok 1 my suite passes first test
not ok 2 my suite fails second test
  AssertionError: expected 1 to equal 2
  ERR_ASSERTION
`

// ava style
const avaPass=`TAP version 13
1..2
ok 1 - first test
ok 2 - second test
2 tests passed
`

const avaFail=`TAP version 13
1..2
ok 1 - first test
not ok 2 - second test
  ---
  name: AssertionError
  ...
1 test failed
1 test passed
`

// Skips should not count as assertion failures
const withSkips=`TAP version 13
1..3
ok 1 - real test
ok 2 - skipped test # skip reason
not ok 3 - another skip # skip
# tests 2
# pass 2
# fail 0
`

// Infrastructure / module not found error
const moduleNotFound=`TAP version 13
not ok 1 - test file
  ---
  message: ERR_MODULE_NOT_FOUND
  ...
1..1
# tests 0
# pass 0
# fail 1
`

// Empty output
const emptyOutput=``

// Timeout-like (no plan, no tests summary)
const noTests=`Starting tests...
`

test('node:test pass output is parsed as pass with correct count', ()=>{
 const r=parseTap(nodeTestPass)
 assert.equal(r.status,'pass')
 assert.equal(r.count,2)
 assert.deepEqual(r.failures,[])
})

test('node:test assertion failure is parsed as assertion with failure names', ()=>{
 const r=parseTap(nodeTestFail)
 assert.equal(r.status,'assertion')
 assert.equal(r.count,2)
 assert.equal(r.failures.length,1)
 assert.ok(r.failures[0].includes('bad assertion'))
})

test('syntax error output is parsed as invalid', ()=>{
 const r=parseTap(nodeTestSyntaxError)
 assert.equal(r.status,'invalid')
})

test('vitest tap pass is parsed correctly', ()=>{
 const r=parseTap(vitestPass)
 assert.equal(r.status,'pass')
 assert.equal(r.count,3)
 assert.deepEqual(r.failures,[])
})

test('vitest tap assertion failure is parsed correctly', ()=>{
 const r=parseTap(vitestFail)
 assert.equal(r.status,'assertion')
 assert.equal(r.failures.length,1)
 assert.ok(r.failures[0].includes('multiply'))
})

test('mocha tap pass is parsed correctly', ()=>{
 const r=parseTap(mochaPass)
 assert.equal(r.status,'pass')
 assert.equal(r.count,2)
})

test('mocha tap assertion failure detected', ()=>{
 const r=parseTap(mochaFail)
 assert.equal(r.status,'assertion')
 assert.equal(r.failures.length,1)
})

test('ava pass output parsed correctly', ()=>{
 const r=parseTap(avaPass)
 assert.equal(r.status,'pass')
 assert.equal(r.count,2)
})

test('ava assertion failure parsed correctly', ()=>{
 const r=parseTap(avaFail)
 assert.equal(r.status,'assertion')
 assert.equal(r.failures.length,1)
})

test('skipped tests are not counted as assertion failures', ()=>{
 const r=parseTap(withSkips)
 assert.equal(r.status,'pass')
 assert.deepEqual(r.failures,[])
})

test('ERR_MODULE_NOT_FOUND results in invalid status', ()=>{
 const r=parseTap(moduleNotFound)
 assert.equal(r.status,'invalid')
 assert.deepEqual(r.failures,[])
})

test('empty output results in invalid status', ()=>{
 const r=parseTap(emptyOutput)
 assert.equal(r.status,'invalid')
 assert.equal(r.count,0)
})

test('output with no test plan or summary results in invalid', ()=>{
 const r=parseTap(noTests)
 assert.equal(r.status,'invalid')
})

test('multiple assertion failures all captured', ()=>{
 const multi=`TAP version 13
1..3
ok 1 - passes
not ok 2 - fails first
not ok 3 - fails second
  AssertionError: ERR_ASSERTION values differ
# tests 3
# pass 1
# fail 2
`
 const r=parseTap(multi)
 assert.equal(r.status,'assertion')
 assert.equal(r.failures.length,2)
})

test('todo directives not counted as assertion failures', ()=>{
 const withTodo=`TAP version 13
1..2
ok 1 - real test
not ok 2 - unimplemented # todo
# tests 1
# pass 1
# fail 0
`
 const r=parseTap(withTodo)
 assert.equal(r.status,'pass')
 assert.deepEqual(r.failures,[])
})
