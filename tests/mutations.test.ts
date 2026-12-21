import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mutations, applyMutation} from '../src/continuous/mutations.ts'
import type {Mutation} from '../src/continuous/mutations.ts'

function id(file: string, source: string, pos: number, from: string, to: string, kind: string): string {
  const preimage = `${file}:${source}:${pos}:${from}:${to}:${kind}`
  return createHash('sha256').update(preimage).digest('hex').slice(0, 16)
}

const FILE = 'test.ts'

test('mutations returns array of Mutation objects with correct shape', () => {
  const src = `export function add(a: number, b: number) { return a + b; }`
  const ms = mutations(FILE, src)
  assert.ok(Array.isArray(ms))
  assert.ok(ms.length > 0)
  for (const m of ms) {
    assert.ok(typeof m.id === 'string' && m.id.length === 16)
    assert.ok(typeof m.line === 'number' && m.line >= 1)
    assert.ok(typeof m.pos === 'number')
    assert.ok(typeof m.from === 'string')
    assert.ok(typeof m.to === 'string')
    assert.ok(typeof m.kind === 'string')
  }
})

test('arithmetic mutation flips + to -', () => {
  const src = `function f(a:number,b:number){return a+b}`
  const ms = mutations(FILE, src)
  const arith = ms.filter(m => m.kind === 'arithmetic')
  assert.ok(arith.length > 0)
  const flip = arith.find(m => m.from === '+' && m.to === '-')
  assert.ok(flip, 'should flip + to -')
})

test('arithmetic mutation flips - to +', () => {
  const src = `function f(a:number,b:number){return a-b}`
  const ms = mutations(FILE, src)
  const flip = ms.find(m => m.kind === 'arithmetic' && m.from === '-' && m.to === '+')
  assert.ok(flip, 'should flip - to +')
})

test('comparison mutations', () => {
  const cases: Array<[string, string]> = [
    ['>', '>='], ['>=', '>'], ['<', '<='], ['<=', '<'],
    ['===', '!=='], ['!==', '==='], ['==', '!='], ['!=', '==']
  ]
  for (const [from, to] of cases) {
    const src = `function f(a:number){return a${from}0}`
    const ms = mutations(FILE, src)
    const m = ms.find(x => x.kind === 'comparison' && x.from === from && x.to === to)
    assert.ok(m, `should flip ${from} to ${to}`)
  }
})

test('logical mutations', () => {
  const src = `function f(a:boolean,b:boolean){return a&&b||false}`
  const ms = mutations(FILE, src)
  const andFlip = ms.find(m => m.kind === 'logical' && m.from === '&&' && m.to === '||')
  const orFlip = ms.find(m => m.kind === 'logical' && m.from === '||' && m.to === '&&')
  assert.ok(andFlip, 'should flip && to ||')
  assert.ok(orFlip, 'should flip || to &&')
})

test('boolean literal mutations', () => {
  const src = `const a = true; const b = false;`
  const ms = mutations(FILE, src)
  const trueFlip = ms.find(m => m.kind === 'boolean' && m.from === 'true' && m.to === 'false')
  const falseFlip = ms.find(m => m.kind === 'boolean' && m.from === 'false' && m.to === 'true')
  assert.ok(trueFlip, 'should flip true to false')
  assert.ok(falseFlip, 'should flip false to true')
})

test('integer boundary mutations', () => {
  const src = `function f(x:number){return x>5}`
  const ms = mutations(FILE, src)
  const up = ms.find(m => m.kind === 'boundary' && m.from === '5' && m.to === '6')
  const down = ms.find(m => m.kind === 'boundary' && m.from === '5' && m.to === '4')
  assert.ok(up, 'should produce n+1 boundary')
  assert.ok(down, 'should produce n-1 boundary')
})

test('integer 0 boundary: only +1, no -1', () => {
  const src = `function f(x:number){return x>0}`
  const ms = mutations(FILE, src)
  const up = ms.find(m => m.kind === 'boundary' && m.from === '0' && m.to === '1')
  const down = ms.find(m => m.kind === 'boundary' && m.from === '0' && m.to === '-1')
  assert.ok(up, 'should produce 0->1')
  assert.ok(!down, 'should not produce 0->-1')
})

test('Math.floor/ceil mutations', () => {
  const src = `function f(x:number){return Math.floor(x)}`
  const ms = mutations(FILE, src)
  const m = ms.find(x => x.kind === 'math' && x.from === 'floor' && x.to === 'ceil')
  assert.ok(m, 'should flip Math.floor to Math.ceil')
})

test('Math.ceil/floor mutations', () => {
  const src = `function f(x:number){return Math.ceil(x)}`
  const ms = mutations(FILE, src)
  const m = ms.find(x => x.kind === 'math' && x.from === 'ceil' && x.to === 'floor')
  assert.ok(m, 'should flip Math.ceil to Math.floor')
})

test('return-value mutation wraps non-trivial expression', () => {
  const src = `function f(x:number[]){return x.length}`
  const ms = mutations(FILE, src)
  const m = ms.find(x => x.kind === 'return')
  assert.ok(m, 'should produce return mutation')
  assert.ok(m!.to.startsWith('!('), 'should wrap in !()')
})

test('no mutations in comments', () => {
  const src = `// if a > b return a + b\nfunction f(x:number){return x+1}`
  const ms = mutations(FILE, src)
  for (const m of ms) {
    assert.ok(m.line >= 2, `mutation on line ${m.line} should not be in comment`)
  }
})

test('no mutations in string literals', () => {
  const src = `function f(){return "a===b && c||d"}`
  const ms = mutations(FILE, src)
  // No logical/comparison/arithmetic mutations should fire inside string
  const inString = ms.filter(m => ['arithmetic','comparison','logical'].includes(m.kind))
  assert.equal(inString.length, 0)
})

test('no mutations in import declarations', () => {
  const src = `import {x} from './foo.ts'\nfunction f(a:number){return a+1}`
  const ms = mutations(FILE, src)
  for (const m of ms) {
    assert.ok(m.line >= 2, `mutation should not be in import line`)
  }
})

test('applyMutation replaces text correctly', () => {
  const src = `function f(a:number,b:number){return a+b}`
  const ms = mutations(FILE, src)
  const arith = ms.find(m => m.kind === 'arithmetic' && m.from === '+')!
  const mutated = applyMutation(src, arith)
  assert.ok(mutated.includes('-'), 'mutated source should contain -')
  assert.equal(mutated.slice(arith.pos, arith.pos + arith.to.length), arith.to)
})

test('applyMutation throws on preimage mismatch', () => {
  const src = `function f(a:number){return a+1}`
  const ms = mutations(FILE, src)
  const m = ms[0]
  const badSource = src + ' '
  assert.throws(() => applyMutation(badSource, m), /mismatch/)
})

test('SHA256 id matches expected preimage', () => {
  const src = `function f(a:number,b:number){return a+b}`
  const ms = mutations(FILE, src)
  for (const m of ms) {
    const expected = id(FILE, src, m.pos, m.from, m.to, m.kind)
    assert.equal(m.id, expected, `id mismatch for ${m.kind} mutation`)
  }
})

test('no duplicate mutations (same pos+from+to)', () => {
  const src = `function f(a:number,b:number){return a+b+1}`
  const ms = mutations(FILE, src)
  const keys = ms.map(m => `${m.pos}:${m.from}:${m.to}`)
  const unique = new Set(keys)
  assert.equal(unique.size, keys.length, 'duplicate mutations found')
})

test('results are sorted by position', () => {
  const src = `function f(a:number,b:number){if(a>b){return a-b}else{return a+b}}`
  const ms = mutations(FILE, src)
  for (let i = 1; i < ms.length; i++) {
    assert.ok(ms[i].pos >= ms[i-1].pos, 'mutations should be sorted by pos')
  }
})

test('?? logical mutation', () => {
  const src = `function f(a:number|null){return a??0}`
  const ms = mutations(FILE, src)
  const m = ms.find(x => x.kind === 'logical' && x.from === '??' && x.to === '||')
  assert.ok(m, 'should flip ?? to ||')
})

test('mutations on empty source returns empty array', () => {
  const ms = mutations(FILE, '')
  assert.deepEqual(ms, [])
})

test('mutations on type-only file returns empty array', () => {
  const src = `type Foo = {a: number; b: string}`
  const ms = mutations(FILE, src)
  // Type nodes should produce no mutations (no runtime expressions)
  assert.equal(ms.length, 0)
})

test('line number is correct for multiline source', () => {
  const src = `function f(a:number) {\n  return a + 1\n}`
  const ms = mutations(FILE, src)
  const arith = ms.find(m => m.kind === 'arithmetic')
  assert.ok(arith)
  assert.equal(arith!.line, 2)
})
