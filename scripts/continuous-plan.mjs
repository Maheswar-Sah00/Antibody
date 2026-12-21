/**
 * scripts/continuous-plan.mjs
 * Generates runs/continuous/plan.json for genuine mutation testing
 * using real git snapshots under runs/targets/NAME.
 */

import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { git } from '../src/live/tools.ts'
import { mutations } from '../src/continuous/mutations.ts'

const OUTPUT = 'runs/continuous/plan.json'

if (existsSync(OUTPUT)) {
  throw new Error('Output plan already exists: ' + OUTPUT)
}

mkdirSync('runs/continuous', { recursive: true })

// ---------------------------------------------------------------------------
// Repo descriptors
// ---------------------------------------------------------------------------

/**
 * Small single-file packages: index.js + test.js
 * runner: 'ava' if test imports from 'ava', else 'esm'
 */
const SMALL_PACKAGES = [
  'pretty-ms',
  'parse-ms',
  'pretty-bytes',
  'escape-string-regexp',
  'camelcase',
  'decamelize',
  'round-to',
  'semver-regex',
  'strip-indent',
  'indent-string',
  'quick-lru',
  'array-move',
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * List files from git ls-tree at HEAD, checking for symlinks.
 * Returns entries: { mode, type, sha, path }
 */
function lsTree(repoPath) {
  const output = git(repoPath, 'ls-tree', '-r', '--long', 'HEAD')
  return output.trim().split('\n').filter(Boolean).map(line => {
    // format: mode SP type SP sha TAB path
    const tab = line.indexOf('\t')
    const path = line.slice(tab + 1)
    const parts = line.slice(0, tab).trim().split(/\s+/)
    return { mode: parts[0], type: parts[1], sha: parts[2], path }
  })
}

/**
 * Refuse symlinks: mode 120000 means symlink in git.
 */
function refuseSymlinks(entries, repoName) {
  for (const e of entries) {
    if (e.mode === '120000') {
      throw new Error('Symlink found in ' + repoName + ': ' + e.path)
    }
  }
}

/**
 * Read a file from git at HEAD using git show.
 */
function showFile(repoPath, filePath) {
  return git(repoPath, 'show', 'HEAD:' + filePath)
}

/**
 * Archive a repo (or subtree) to a tar file.
 * For date-fns we use HEAD:pkgs/core prefix.
 */


/**
 * Get HEAD sha for a repo.
 */
function headSha(repoPath) {
  return git(repoPath, 'rev-parse', 'HEAD').trim()
}

/**
 * Save source file content under runs/continuous/NAME/FILE.
 */
function saveSource(continuousDir, filePath, content) {
  const dest = join(continuousDir, filePath)
  mkdirSync(join(dest, '..'), { recursive: true })
  writeFileSync(dest, content)
}

// ---------------------------------------------------------------------------
// Plan entry builder
// ---------------------------------------------------------------------------

/**
 * Build plan entries for one repo.
 * @param {string} repoName
 * @param {string} repoPath - path under runs/targets/
 * @param {string} runner
 * @param {{sourcePath: string, testPath: string}[]} pairs - source/test file pairs
 * @param {string} treeTar - path to the archived tar
 * @param {string} sha
 */
function buildEntries(repoName, runner, pairs, treeTar, sha) {
  const entries = []

  for (const { sourcePath, testPath, sourceContent } of pairs) {
    const muts = mutations(sourcePath, sourceContent)
    for (const mutant of muts) {
      entries.push({
        repo: repoName,
        sha,
        runner,
        file: sourcePath,
        test: testPath,
        tree: treeTar,
        sourcePath,
        mutant,
      })
    }
  }

  return entries
}

// ---------------------------------------------------------------------------
// Process repos
// ---------------------------------------------------------------------------

const allEntries = []

// --- ramda ---
{
  const name = 'ramda'
  const repoPath = resolve('runs/targets', name)
  const continuousDir = resolve('runs/continuous', name)
  mkdirSync(continuousDir, { recursive: true })

  const sha = headSha(repoPath)

  // Check ls-tree for symlinks
  const entries = lsTree(repoPath)
  refuseSymlinks(entries, name)

  // Find source/test pairs: source/NAME.js and test/NAME.js
  const sourceFiles = entries.filter(e => /^source\/[^/]+\.js$/.test(e.path))
  const testFiles = new Set(entries.filter(e => /^test\/[^/]+\.js$/.test(e.path)).map(e => e.path))

  const pairs = []
  for (const e of sourceFiles) {
    const baseName = e.path.replace(/^source\//, '').replace(/\.js$/, '')
    const testPath = `test/${baseName}.js`
    if (!testFiles.has(testPath)) continue

    const sourceContent = showFile(repoPath, e.path)
    saveSource(continuousDir, e.path, sourceContent)
    

    pairs.push({ sourcePath: e.path, testPath, sourceContent })
  }

  // Archive: include source and test dirs
  const tarPath = resolve(continuousDir, 'tree.tar')
  git(repoPath, 'archive', '--format=tar', '-o', tarPath, 'HEAD', 'source', 'test')

  const repoEntries = buildEntries(name, 'ramda', pairs, tarPath, sha)
  allEntries.push(...repoEntries)
}

// --- date-fns ---
{
  const name = 'date-fns'
  const repoPath = resolve('runs/targets', name)
  const continuousDir = resolve('runs/continuous', name)
  mkdirSync(continuousDir, { recursive: true })

  const sha = headSha(repoPath)

  // Check ls-tree for symlinks
  const entries = lsTree(repoPath)
  refuseSymlinks(entries, name)

  // Source paths are under pkgs/core/src/NAME/index.ts
  // Test paths are under pkgs/core/src/NAME/test.ts
  // After strip of pkgs/core/, they become src/NAME/index.ts and src/NAME/test.ts
  const srcPrefix = 'pkgs/core/'

  const sourceFiles = entries.filter(e => /^pkgs\/core\/src\/[^/]+\/index\.ts$/.test(e.path))
  const testPaths = new Set(entries.filter(e => /^pkgs\/core\/src\/[^/]+\/test\.ts$/.test(e.path)).map(e => e.path))

  const pairs = []
  for (const e of sourceFiles) {
    const testFullPath = e.path.replace(/\/index\.ts$/, '/test.ts')
    if (!testPaths.has(testFullPath)) continue

    // Strip pkgs/core/ prefix for the file path used in plan
    const sourcePath = e.path.slice(srcPrefix.length) // e.g. src/NAME/index.ts
    const testPath = testFullPath.slice(srcPrefix.length) // e.g. src/NAME/test.ts

    const sourceContent = showFile(repoPath, e.path)
    saveSource(continuousDir, sourcePath, sourceContent)
    

    pairs.push({ sourcePath, testPath, sourceContent })
  }

  // Archive pkgs/core subtree: git archive HEAD:pkgs/core src
  // This archives the 'src' subdirectory under pkgs/core, so paths inside are src/NAME/...
  const tarPath = resolve(continuousDir, 'tree.tar')
  git(repoPath, 'archive', '--format=tar', '-o', tarPath, 'HEAD:pkgs/core', 'src')

  const repoEntries = buildEntries(name, 'dates', pairs, tarPath, sha)
  allEntries.push(...repoEntries)
}

// --- small single-file packages ---
for (const name of SMALL_PACKAGES) {
  const repoPath = resolve('runs/targets', name)
  const continuousDir = resolve('runs/continuous', name)
  mkdirSync(continuousDir, { recursive: true })

  const sha = headSha(repoPath)

  // Check ls-tree for symlinks
  const entries = lsTree(repoPath)
  refuseSymlinks(entries, name)

  const entryPaths = new Set(entries.map(e => e.path))

  if (!entryPaths.has('index.js') || !entryPaths.has('test.js')) {
    // Skip repos that don't have both files
    continue
  }

  const sourceContent = showFile(repoPath, 'index.js')
  const testContent = showFile(repoPath, 'test.js')

  saveSource(continuousDir, 'index.js', sourceContent)
  saveSource(continuousDir, 'test.js', testContent)

  // Determine runner
  const runner = /from ['"]ava['"]/.test(testContent) ? 'ava' : 'esm'

  // Archive only index.js and test.js
  const tarPath = resolve(continuousDir, 'tree.tar')
  git(repoPath, 'archive', '--format=tar', '-o', tarPath, 'HEAD', 'index.js', 'test.js')

  const pairs = [{ sourcePath: 'index.js', testPath: 'test.js', sourceContent }]
  const repoEntries = buildEntries(name, runner, pairs, tarPath, sha)
  allEntries.push(...repoEntries)
}

// ---------------------------------------------------------------------------
// Deduplicate
// ---------------------------------------------------------------------------

const seen = new Set()
const unique = allEntries.filter(e => {
  const key = `${e.repo}:${e.sha}:${e.file}:${e.mutant.id}:${e.mutant.pos}:${e.mutant.from}:${e.mutant.to}`
  if (seen.has(key)) return false
  seen.add(key)
  return true
})

// ---------------------------------------------------------------------------
// Sort: round-robin across files within each repo
// ---------------------------------------------------------------------------

// Group by repo+file
const byFile = new Map()
for (const e of unique) {
  const k = `${e.repo}:${e.file}`
  if (!byFile.has(k)) byFile.set(k, [])
  byFile.get(k).push(e)
}

// Sort each group by mutation index (pos)
for (const group of byFile.values()) {
  group.sort((a, b) => a.mutant.pos-b.mutant.pos)
}

// Round-robin across files
const groups = [...byFile.values()]
const sorted = []
const indices = new Array(groups.length).fill(0)
let remaining = unique.length

while (remaining > 0) {
  for (let g = 0; g < groups.length; g++) {
    const i = indices[g]
    if (i < groups[g].length) {
      sorted.push(groups[g][i])
      indices[g]++
      remaining--
    }
  }
}

// ---------------------------------------------------------------------------
// Write plan
// ---------------------------------------------------------------------------

writeFileSync(OUTPUT, JSON.stringify(sorted, null, 2))
console.log(`Wrote ${sorted.length} plan entries to ${OUTPUT}`)
