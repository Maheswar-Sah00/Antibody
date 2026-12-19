import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';

const cases = [
 {
  "name": "empty selection",
  "parent": "x.length?x:[1]",
  "csv": "x",
  "json": "(x.length?x:[1])",
  "clean": "x",
  "tests": [
   [
    [],
    []
   ],
   [
    [
     2
    ],
    [
     2
    ]
   ],
   [
    [
     3,
     4
    ],
    [
     3,
     4
    ]
   ]
  ]
 },
 {
  "name": "zero discount",
  "parent": "x||10",
  "csv": "x??10",
  "json": "(x||10)",
  "clean": "x??10",
  "tests": [
   [
    0,
    0
   ],
   [
    null,
    10
   ],
   [
    5,
    5
   ]
  ]
 },
 {
  "name": "page count",
  "parent": "Math.floor(x/5)",
  "csv": "Math.ceil(x/5)",
  "json": "(Math.floor(x/5))",
  "clean": "Math.ceil(x/5)",
  "tests": [
   [
    6,
    2
   ],
   [
    5,
    1
   ],
   [
    10,
    2
   ]
  ]
 },
 {
  "name": "inclusive threshold",
  "parent": "x>18",
  "csv": "x>=18",
  "json": "(x>18)",
  "clean": "x>=18",
  "tests": [
   [
    18,
    true
   ],
   [
    17,
    false
   ],
   [
    19,
    true
   ]
  ]
 },
 {
  "name": "negative zero",
  "parent": "Math.trunc(x)",
  "csv": "Math.floor(x)",
  "json": "(Math.trunc(x))",
  "clean": "Math.floor(x)",
  "tests": [
   [
    -1.2,
    -2
   ],
   [
    1,
    1
   ],
   [
    2.5,
    2
   ]
  ]
 },
 {
  "name": "case insensitive key",
  "parent": "x.trim()",
  "csv": "x.trim().toLowerCase()",
  "json": "(x.trim())",
  "clean": "x.trim().toLowerCase()",
  "tests": [
   [
    "AB",
    "ab"
   ],
   [
    " a ",
    "a"
   ],
   [
    "b",
    "b"
   ]
  ]
 },
 {
  "name": "unicode count",
  "parent": "x.length",
  "csv": "Array.from(x).length",
  "json": "(x.length)",
  "clean": "Array.from(x).length",
  "tests": [
   [
    "🦊",
    1
   ],
   [
    "a",
    1
   ],
   [
    "ab",
    2
   ]
  ]
 },
 {
  "name": "deduplicate",
  "parent": "x",
  "csv": "Array.from(new Set(x))",
  "json": "(x)",
  "clean": "Array.from(new Set(x))",
  "tests": [
   [
    [
     1,
     1
    ],
    [
     1
    ]
   ],
   [
    [
     1
    ],
    [
     1
    ]
   ],
   [
    [],
    []
   ]
  ]
 },
 {
  "name": "numeric ordering",
  "parent": "x.slice().sort()",
  "csv": "x.slice().sort((a,b)=>a-b)",
  "json": "(x.slice().sort())",
  "clean": "x.slice().sort((a,b)=>a-b)",
  "tests": [
   [
    [
     10,
     2
    ],
    [
     2,
     10
    ]
   ],
   [
    [
     2,
     1
    ],
    [
     1,
     2
    ]
   ],
   [
    [
     1
    ],
    [
     1
    ]
   ]
  ]
 },
 {
  "name": "null option",
  "parent": "x===null?false:true",
  "csv": "Boolean(x)",
  "json": "(x===null?false:true)",
  "clean": "Boolean(x)",
  "tests": [
   [
    0,
    false
   ],
   [
    null,
    false
   ],
   [
    1,
    true
   ]
  ]
 },
 {
  "name": "remove blank lines",
  "parent": "x.filter(Boolean)",
  "csv": "x.filter(v=>v.trim())",
  "json": "(x.filter(Boolean))",
  "clean": "x.filter(v=>v.trim())",
  "tests": [
   [
    [
     " "
    ],
    []
   ],
   [
    [
     "a"
    ],
    [
     "a"
    ]
   ],
   [
    [],
    []
   ]
  ]
 },
 {
  "name": "clamp lower bound",
  "parent": "Math.min(10,x)",
  "csv": "Math.max(0,Math.min(10,x))",
  "json": "(Math.min(10,x))",
  "clean": "Math.max(0,Math.min(10,x))",
  "tests": [
   [
    -1,
    0
   ],
   [
    3,
    3
   ],
   [
    11,
    10
   ]
  ]
 }
]
for (let i = 0; i < 12; i++) {
  const c = cases[i];
  const labDir = `runs/lab/${i}`;
  
  if(existsSync(labDir)) continue;
  mkdirSync(labDir, { recursive: true });
  
  writeFileSync(`${labDir}/csv.js`, `export default function transform(x) {
  return ${c.parent};
}`);
  
  writeFileSync(`${labDir}/json.js`, `export default function transform(x) {
  return ${c.json};
}`);
  
  writeFileSync(`${labDir}/clean.js`, `export default function transform(x) {
  return ${c.clean};
}`);
  
  const testCode = c.tests.map((pair, idx) => {
    const [input, expected] = pair;
    return `test('case ${idx}', () => {
  deepStrictEqual(transform(${JSON.stringify(input)}), ${JSON.stringify(expected)});
});`;
  }).join('\n');
  
  writeFileSync(`${labDir}/test.js`, `import { test } from 'node:test';
import { deepStrictEqual } from 'node:assert/strict';
import transform from './csv.js';

${testCode}
`);
  
  execFileSync('git', ['init'], { cwd: labDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: labDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: labDir, stdio: 'pipe' });
  execFileSync('git', ['add', '.'], { cwd: labDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'parent'], { cwd: labDir, stdio: 'pipe' });
  
  writeFileSync(`${labDir}/csv.js`, `export default function transform(x) {
  return ${c.csv};
}`);
  
  execFileSync('git', ['add', 'csv.js'], { cwd: labDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', c.name], { cwd: labDir, stdio: 'pipe' });
  
  writeFileSync(`runs/lab/${i}.json`, JSON.stringify({
    repo: labDir,
    fix: 'HEAD',
    target: 'HEAD',
    file: 'csv.js',
    test: 'test.js',
    siblings: ['json.js', 'clean.js'],
    repair: i < 2
  }));
}
