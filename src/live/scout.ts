import ts from 'typescript'
import {resolve} from 'node:path'
import {git, revision, snapshot, group, hash} from './tools.ts'
import {symbols} from './indexer.ts'

/** Extract the default-exported function's name and parameter count from ESM JS source, or null if absent/ineligible. */
function defaultExport(source: string): {name: string; arity: number} | null {
  const unit = ts.createSourceFile('_.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  let name: string | null = null
  let arity: number | null = null

  function arityOf(node: ts.FunctionLikeDeclaration): number {
    return node.parameters.length
  }

  for (const stmt of unit.statements) {
    // export default function name(...) {}
    if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
      stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
    ) {
      name = stmt.name?.text ?? null
      if (name === null) return null
      arity = arityOf(stmt)
      break
    }
    // export default expr  (ExportAssignment)
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const expr = stmt.expression
      // export default function name(...) {}
      if (ts.isFunctionExpression(expr)) {
        name = expr.name?.text ?? null
        if (name === null) return null
        arity = arityOf(expr)
        break
      }
      // export default identifier
      if (ts.isIdentifier(expr)) {
        // find var/let/const or function declaration with that name
        const id = expr.text
        for (const s of unit.statements) {
          if (ts.isFunctionDeclaration(s) && s.name?.text === id) {
            name = id
            arity = arityOf(s)
            break
          }
          if (ts.isVariableStatement(s)) {
            for (const decl of s.declarationList.declarations) {
              if (ts.isIdentifier(decl.name) && decl.name.text === id && decl.initializer) {
                const init = decl.initializer
                if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
                  name = id
                  arity = arityOf(init)
                  break
                }
              }
            }
          }
          if (name !== null) break
        }
        break
      }
      // export default (...) => ...  or  export default function(...) anonymous
      if (ts.isArrowFunction(expr)) {
        // anonymous arrow function - no name, skip
        return null
      }
      return null
    }
  }

  if (name === null || arity === null) return null
  return {name, arity}
}

/** Returns true if file is purely a re-export or import-only (no logic). */
function isReexportOrImportOnly(source: string): boolean {
  const unit = ts.createSourceFile('_.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  let hasLogic = false
  for (const stmt of unit.statements) {
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression))
    ) {
      continue
    }
    hasLogic = true
    break
  }
  return !hasLogic
}

/** Returns true if the file imports from other modules (has imports from non-node builtins). */
function hasExternalImports(source: string): boolean {
  const unit = ts.createSourceFile('_.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  for (const stmt of unit.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const spec = stmt.moduleSpecifier
      if (ts.isStringLiteral(spec)) {
        const val = spec.text
        // allow node: builtins, exclude any relative or package imports
        if (!val.startsWith('node:')) return true
      }
    }
  }
  return false
}

function main() {
  const args = process.argv.slice(2)
  if (args.length < 5) {
    process.stderr.write('Usage: node src/live/scout.ts REPO FIX TARGET FILE TEST\n')
    process.exit(1)
  }
  const [repoArg, fixArg, targetArg, fileArg, testArg] = args

  // Validate file/test groups
  group(fileArg)
  group(testArg, true)

  const repo = resolve(repoArg)
  const fixSha = revision(repo, fixArg)
  const targetSha = revision(repo, targetArg)

  // Get target file source and extract its default export signature
  const targetSource = snapshot(repo, targetSha, fileArg)
  const targetSig = defaultExport(targetSource)
  if (targetSig === null) {
    throw new Error('Target file has no named default-exported function')
  }

  // Get changed symbols from the fix diff for ranking
  const parentSha = revision(repo, fixSha + '^')
  const patch = git(repo, 'diff', '--no-ext-diff', '--no-textconv', '-U0', parentSha, fixSha, '--', fileArg)
  const changed = patch.split('\n').filter(l => /^[+-][^+-]/.test(l)).map(l => l.slice(1)).join('\n')
  const terms = symbols(fileArg, changed)

  // List all JS files at target revision
  const allFiles = git(repo, 'ls-tree', '-r', '--name-only', targetSha)
    .split('\n')
    .map(s => s.trim())
    .filter(s => /\.(js|mjs)$/.test(s))

  // Normalize source and test paths for exclusion
  const sourceFiles = new Set(group(fileArg).map(s => s.toLowerCase()))
  const testFiles = new Set(group(testArg, true).map(s => s.toLowerCase()))

  // Collect candidates
  const seen = new Set<string>()
  const candidates: Array<{file: string; score: number; name: string}> = []

  for (const name of allFiles) {
    const lower = name.toLowerCase()

    // Exclude source and test files
    if (sourceFiles.has(lower) || testFiles.has(lower)) continue

    // Exclude by path: test, fixture, deps, node_modules
    if (
      /(^|\/)(__tests__|tests?|spec|fixtures?|node_modules|vendor|coverage|runs)\//i.test(name) ||
      /\.(test|spec)\.(m?js)$/i.test(name) ||
      name.startsWith('.') ||
      /(^|\/)\./.test(name)
    ) continue

    // Restrict to root-level single segment files (single root ESM JS files)
    if (!/^[\w-]+\.(js|mjs)$/.test(name)||/(test|fixture|node_modules)/i.test(name)) continue

    // Deduplicate by path
    if (seen.has(lower)) continue
    seen.add(lower)

    let source: string
    try {
      source = snapshot(repo, targetSha, name)
    } catch {
      continue
    }

    // Must have same default exported function name and arity
    const sig = defaultExport(source)
    if (sig === null) continue
    if (sig.name !== targetSig.name || sig.arity !== targetSig.arity) continue

    // Exclude re-exports and import-only files
    if (isReexportOrImportOnly(source)) continue

    // Exclude files that import from non-node modules (non-self-contained)
    if (hasExternalImports(source)) continue

    // Rank by shared identifiers
    const fileSyms = symbols(name, source)
    const shared = [...terms].filter(t => fileSyms.has(t))
    const score = shared.length

    candidates.push({file: name, score, name: hash(name)})
  }

  if (candidates.length === 0) {
    throw new Error('No eligible sibling candidates found')
  }

  // Sort: descending score, then deterministic tie-break by file path
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0
  })

  const siblings = candidates.slice(0, 8).map(c => c.file)

  const spec = {
    repo: repo,
    fix: fixSha,
    target: targetSha,
    file: fileArg,
    test: testArg,
    siblings,
    repair: false
  }

  process.stdout.write(JSON.stringify(spec, null, 2) + '\n')
}

main()
