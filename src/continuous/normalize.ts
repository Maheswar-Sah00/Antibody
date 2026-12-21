import ts from 'typescript'

/** Describes one import binding extracted from a source file */
interface Binding {
  moduleSpecifier: string
  /** undefined means default import */
  importedName: string | undefined
  localName: string
}

/** Parse all static top-level import declarations from source text */
function extractBindings(source: string): Binding[] {
  const sf = ts.createSourceFile('__normalize__.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const bindings: Binding[] = []
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const mod = (stmt.moduleSpecifier as ts.StringLiteral).text
    const clause = stmt.importClause
    if (!clause) continue
    // default import
    if (clause.name) {
      bindings.push({ moduleSpecifier: mod, importedName: undefined, localName: clause.name.text })
    }
    // named bindings
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) {
        // namespace import: treat importedName as '*' for matching purposes
        bindings.push({ moduleSpecifier: mod, importedName: '*', localName: clause.namedBindings.name.text })
      } else if (ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text
          const localName = el.name.text
          bindings.push({ moduleSpecifier: mod, importedName, localName })
        }
      }
    }
  }
  return bindings
}

/**
 * Allowed modules for a witness test file.
 * Only these may appear in import declarations.
 */
const ALLOWED_MODULES = new Set(['node:test', 'node:assert/strict', './index.js'])

/**
 * Patterns that must not appear anywhere in the witness body (excluding imports that will be stripped).
 * We check the non-import portion of `text`.
 */
const UNSAFE = /\b(eval|require|process|Function)\b\s*[\w.(]|\bdynamic\s+import\b/

/**
 * Reject flags: .skip, .only, dynamic import() calls
 */
const REJECT_FLAGS = /\.(skip|only)\b|(?:^|[^.a-zA-Z])import\s*\(/m

/**
 * normalizeWitness strips leading static import declarations from `text` when
 * every binding they introduce already exists in `existing` with an identical
 * module specifier, imported name, and local name.
 *
 * Rules:
 * - Only strips imports; never modifies the test body.
 * - Only allows imports from: node:test, node:assert/strict, ./index.js
 * - Rejects side-effect imports (import 'mod'), alias mismatches, namespace imports
 *   that don't appear in existing, dynamic imports, eval, require, process, Function,
 *   .skip, .only, and anything other than exactly one top-level test(...) call.
 * - The existing suite must contain the binding (subset is allowed for named imports).
 *
 * @param text     The generated witness text to normalize.
 * @param existing The existing test suite source.
 * @returns        The normalized text with redundant leading imports removed.
 */
export function normalizeWitness(text: string, existing: string): string {
  const sf = ts.createSourceFile('__witness__.ts', text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const existingBindings = extractBindings(existing)

  // Collect all top-level statements and their positions
  const stmts = sf.statements

  // --- Validation of the entire witness ---

  // Check for disallowed patterns in full text
  if (REJECT_FLAGS.test(text)) {
    throw new Error('Witness contains disallowed .skip/.only or dynamic import()')
  }
  if (UNSAFE.test(text)) {
    throw new Error('Witness contains unsafe content (eval/require/process/Function)')
  }

  // Find the boundary between leading imports and the rest
  let importCount = 0
  for (const stmt of stmts) {
    if (!ts.isImportDeclaration(stmt)) break
    importCount++
  }

  const nonImportStmts = Array.from(stmts).slice(importCount)

  // Validate non-import top-level code: exactly one test(...) call expression statement
  let testCallCount = 0
  for (const stmt of nonImportStmts) {
    if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
      const call = stmt.expression
      // The callee must be `test` identifier (bare)
      if (ts.isIdentifier(call.expression) && call.expression.text === 'test') {
        testCallCount++
        // Validate args: test('description', () => { ... })
        if (call.arguments.length < 2) {
          throw new Error('test() call must have at least 2 arguments')
        }
        const [descArg, cbArg] = call.arguments
        if (!ts.isStringLiteral(descArg)) {
          throw new Error('test() first argument must be a string literal')
        }
        const cb = cbArg
        if (
          !ts.isArrowFunction(cb) &&
          !ts.isFunctionExpression(cb)
        ) {
          throw new Error('test() second argument must be an arrow function or function expression')
        }
        continue
      }
    }
    // Any other top-level statement is forbidden
    throw new Error('Witness contains disallowed top-level code outside the test() call')
  }

  if (testCallCount !== 1) {
    throw new Error(`Witness must contain exactly one top-level test() call, found ${testCallCount}`)
  }

  // --- Process leading import declarations ---
  const importDecls = Array.from(stmts).slice(0, importCount) as ts.ImportDeclaration[]

  // Track which character positions to remove
  // We'll determine which import declarations are redundant and can be stripped
  let stripUpTo = 0 // byte position in text up to which we strip

  for (const decl of importDecls) {
    if (!ts.isStringLiteral(decl.moduleSpecifier)) {
      // Can't happen (would not parse as ImportDeclaration), but guard anyway
      break
    }
    const mod = (decl.moduleSpecifier as ts.StringLiteral).text

    // Only allowed modules
    if (!ALLOWED_MODULES.has(mod)) {
      throw new Error(`Witness imports disallowed module: ${mod}`)
    }

    const clause = decl.importClause

    // Side-effect import: import 'mod' — no clause
    if (!clause) {
      throw new Error(`Witness contains side-effect import: import '${mod}'`)
    }

    // Collect bindings this import declaration introduces
    const declBindings: Binding[] = []

    if (clause.name) {
      declBindings.push({ moduleSpecifier: mod, importedName: undefined, localName: clause.name.text })
    }
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) {
        declBindings.push({ moduleSpecifier: mod, importedName: '*', localName: clause.namedBindings.name.text })
      } else if (ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          // Reject aliases: propertyName must not differ from localName in terms of aliasing
          // "import { x as y }" — importedName='x', localName='y' — these must match in existing
          const importedName = el.propertyName ? el.propertyName.text : el.name.text
          const localName = el.name.text
          declBindings.push({ moduleSpecifier: mod, importedName, localName })
        }
      }
    }

    // Check every binding in this decl exists in existing with identical module+importedName+localName
    const allRedundant = declBindings.every(b =>
      existingBindings.some(e =>
        e.moduleSpecifier === b.moduleSpecifier &&
        e.importedName === b.importedName &&
        e.localName === b.localName
      )
    )

    if (!allRedundant) {
      // This import introduces something new; stop stripping here
      break
    }

    // This entire import declaration is redundant; mark it for removal
    // getEnd() gives position after the declaration (may include newline via trivia)
    // We want to strip the full line including trailing newline
    const declEnd = decl.getEnd()
    // Advance past a trailing newline if present
    let pos = declEnd
    if (text[pos] === '\n') pos++
    else if (text[pos] === '\r' && text[pos + 1] === '\n') pos += 2
    stripUpTo = pos
  }

  return text.slice(stripUpTo)
}
