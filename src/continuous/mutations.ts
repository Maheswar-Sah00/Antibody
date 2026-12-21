import ts from 'typescript'
import {createHash} from 'node:crypto'

export interface Mutation {
  file?:string
  id: string
  line: number
  pos: number
  from: string
  to: string
  kind: string
}

function sha256id(file: string, source: string, pos: number, from: string, to: string, kind: string): string {
  const preimage = `${file}:${source}:${pos}:${from}:${to}:${kind}`
  return createHash('sha256').update(preimage).digest('hex').slice(0, 16)
}

function lineOf(source: string, pos: number): number {
  let line = 1
  for (let i = 0; i < pos; i++) {
    if (source[i] === '\n') line++
  }
  return line
}

/** Collect all string/template literal ranges and comment ranges to avoid mutating them */
function collectExcludedRanges(source: string, sf: ts.SourceFile): Array<[number, number]> {
  const ranges: Array<[number, number]> = []

  // comments
  const commentRanges = [
    ...(ts.getLeadingCommentRanges(source, 0) ?? []),
    ...(ts.getTrailingCommentRanges(source, 0) ?? []),
  ]
  function collectComments(node: ts.Node) {
    const leading = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []
    const trailing = ts.getTrailingCommentRanges(source, node.getEnd()) ?? []
    for (const r of [...leading, ...trailing]) ranges.push([r.pos, r.end])
    ts.forEachChild(node, collectComments)
  }
  collectComments(sf)
  for (const r of commentRanges) ranges.push([r.pos, r.end])

  // string literals and template literals
  function collectStrings(node: ts.Node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      ranges.push([node.getStart(sf), node.getEnd()])
    }
    ts.forEachChild(node, collectStrings)
  }
  collectStrings(sf)

  return ranges
}

function isExcluded(pos: number, end: number, excluded: Array<[number, number]>): boolean {
  for (const [a, b] of excluded) {
    if (pos >= a && end <= b) return true
    if (pos < b && end > a) return true
  }
  return false
}

/** Is node inside an import declaration or type position? */
function isInImportOrType(node: ts.Node): boolean {
  let cur: ts.Node = node
  while (cur.parent) {
    cur = cur.parent
    if (
      ts.isImportDeclaration(cur) ||
      ts.isImportEqualsDeclaration(cur) ||
      ts.isTypeAliasDeclaration(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeNode(cur)
    ) return true
  }
  return false
}

/** Is this node a declaration name (variable/function/class/parameter name)? */
function isDeclarationName(node: ts.Node): boolean {
  const p = node.parent
  if (!p) return false
  if (
    (ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) ||
     ts.isMethodDeclaration(p) || ts.isClassDeclaration(p) ||
     ts.isParameter(p) || ts.isPropertyDeclaration(p)) &&
    (p as ts.NamedDeclaration).name === node
  ) return true
  return false
}

export function mutations(file: string, source: string): Mutation[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const excluded = collectExcludedRanges(source, sf)
  const seen = new Set<string>()
  const result: Mutation[] = []

  function emit(pos: number, end: number, from: string, to: string, kind: string) {
    if (isExcluded(pos, end, excluded)) return
    // verify text matches
    if (source.slice(pos, end) !== from) return
    const key = `${pos}:${from}:${to}`
    if (seen.has(key)) return
    seen.add(key)
    const id = sha256id(file, source, pos, from, to, kind)
    result.push({ file,id, line: lineOf(source, pos), pos, from, to, kind })
  }

  function visit(node: ts.Node) {
    if (isInImportOrType(node)) { ts.forEachChild(node, visit); return }

    // Binary expressions
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken
      const opText = op.getText(sf)
      const pos = op.getStart(sf)
      const end = op.getEnd()

      const compFlips: Record<string, string> = {
        '>': '>=', '>=': '>', '<': '<=', '<=': '<',
        '==': '!=', '!=': '==', '===': '!==', '!==': '==='
      }
      if (compFlips[opText]) {
        emit(pos, end, opText, compFlips[opText], 'comparison')
      }

      const arithFlips: Record<string, string> = { '+': '-', '-': '+' }
      if (arithFlips[opText]) {
        emit(pos, end, opText, arithFlips[opText], 'arithmetic')
      }

      const logicFlips: Record<string, string> = { '&&': '||', '||': '&&', '??': '||' }
      if (logicFlips[opText]) {
        emit(pos, end, opText, logicFlips[opText], 'logical')
      }
    }

    // Prefix unary: logical not flip
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === ts.SyntaxKind.ExclamationToken) {
        const pos = node.getStart(sf)
        emit(pos, pos + 1, '!', '', 'logical')
      }
    }

    // Boolean literals
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
      const pos = node.getStart(sf)
      emit(pos, pos + 4, 'true', 'false', 'boolean')
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
      const pos = node.getStart(sf)
      emit(pos, pos + 5, 'false', 'true', 'boolean')
    }

    // Integer numeric literals: threshold ±1
    if (ts.isNumericLiteral(node)) {
      const p = node.parent
      // skip declaration initializers for named exports/consts at top level only if they are plain declarations
      // but do mutate literals inside expressions and function bodies
      const val = node.getText(sf)
      if (/^\d+$/.test(val) && !isDeclarationName(node)) {
        const pos = node.getStart(sf)
        const end = node.getEnd()
        const n = Number.parseInt(val, 10)
        emit(pos, end, val, String(n + 1), 'boundary')
        if (n > 0) emit(pos, end, val, String(n - 1), 'boundary')
      }
    }

    // Math.floor <-> Math.ceil
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const pa = node.expression as ts.PropertyAccessExpression
      if (
        ts.isIdentifier(pa.expression) &&
        pa.expression.getText(sf) === 'Math'
      ) {
        const name = pa.name.getText(sf)
        const namePos = pa.name.getStart(sf)
        const nameEnd = pa.name.getEnd()
        if (name === 'floor') emit(namePos, nameEnd, 'floor', 'ceil', 'math')
        if (name === 'ceil') emit(namePos, nameEnd, 'ceil', 'floor', 'math')
        if (name === 'min') emit(namePos, nameEnd, 'min', 'max', 'math')
        if (name === 'max') emit(namePos, nameEnd, 'max', 'min', 'math')
      }
    }

    // Return-value mutations
    if (ts.isReturnStatement(node) && node.expression) {
      const expr = node.expression
      // If returning a boolean literal, flip handled above
      // If returning a numeric literal, threshold handled above
      // For other expressions: negate (wrap in !)
      if (
        expr.kind!==ts.SyntaxKind.TrueKeyword && expr.kind!==ts.SyntaxKind.FalseKeyword &&
        !ts.isNumericLiteral(expr) &&
        !ts.isPrefixUnaryExpression(expr)
      ) {
        // Insert negation before expression — only for expressions that could be truthy-tested
        // We emit a "return !expr" style mutation by replacing the expr text with "!(<expr>)"
        const epos = expr.getStart(sf)
        const eend = expr.getEnd()
        const etext = source.slice(epos, eend)
        if (!isExcluded(epos, eend, excluded)) {
          const key = `ret:${epos}:${etext}`
          if (!seen.has(key)) {
            seen.add(key)
            const id = sha256id(file, source, epos, etext, `!(${etext})`, 'return')
            result.push({ file,id, line: lineOf(source, epos), pos: epos, from: etext, to: `!(${etext})`, kind: 'return' })
          }
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  result.sort((a, b) => a.pos - b.pos)
  return result
}

export function applyMutation(source: string, m: Mutation): string {
  if ((m.file && sha256id(m.file,source,m.pos,m.from,m.to,m.kind)!==m.id) || source.slice(m.pos, m.pos + m.from.length) !== m.from) {
    throw new Error(`Mutation preimage mismatch at pos ${m.pos}: expected ${JSON.stringify(m.from)}, got ${JSON.stringify(source.slice(m.pos, m.pos + m.from.length))}`)
  }
  return source.slice(0, m.pos) + m.to + source.slice(m.pos + m.from.length)
}
