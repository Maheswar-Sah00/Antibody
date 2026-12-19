import test from 'node:test'
import { strict as assert } from 'node:assert'
import { before, after, jsonExport } from '../fixtures/exports.ts'

test('Tirion regression assertions',()=>{
const allNumbers = [1, 2, 3, 4, 5]
const emptySelection: number[] = []
const nonEmptySelection = [2, 4]

console.log('Testing before()')
// before: returns selection if selection has length, otherwise returns all
assert.deepStrictEqual(before(allNumbers), allNumbers, 'before with no selection returns all')
assert.deepStrictEqual(before(allNumbers, emptySelection), allNumbers, 'before with explicit empty selection returns all')
assert.deepStrictEqual(before(allNumbers, nonEmptySelection), nonEmptySelection, 'before with non-empty selection returns selection')
console.log('✓ before tests passed')

console.log('\nTesting after()')
// after: returns all if selection is undefined, otherwise returns selection (even if empty)
assert.deepStrictEqual(after(allNumbers), allNumbers, 'after with no selection returns all')
assert.deepStrictEqual(after(allNumbers, emptySelection), emptySelection, 'after with explicit empty selection returns empty selection')
assert.deepStrictEqual(after(allNumbers, nonEmptySelection), nonEmptySelection, 'after with non-empty selection returns selection')
console.log('✓ after tests passed')

console.log('\nTesting jsonExport()')
// jsonExport: returns all if selection is falsy or empty, otherwise returns selection
assert.deepStrictEqual(jsonExport(allNumbers), allNumbers, 'jsonExport with no selection returns all')
assert.deepStrictEqual(jsonExport(allNumbers, emptySelection), allNumbers, 'jsonExport with explicit empty selection returns all')
assert.deepStrictEqual(jsonExport(allNumbers, nonEmptySelection), nonEmptySelection, 'jsonExport with non-empty selection returns selection')
console.log('✓ jsonExport tests passed')

console.log('\n✓ All tests passed')

 
})
