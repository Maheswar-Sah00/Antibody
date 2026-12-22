# Antibody

[Open the morning report](https://maheswar-sah00.github.io/Antibody/#report) · [Run log](runs/run-log.md) · [Local result viewer](https://maheswar-sah00.github.io/Antibody/#inspect)

The December 21 hosted workflow processed 22,192 checks across two sequential workers with 8h 01m 32s in progress and a 57s handoff. It ran on 5a17e78 without generation. Historical matches require review. Use the Local tab for the earlier interrupted shift shown in the walkthrough. Tirion used Anthropic Claude models. OpenAI Codex also assisted development and verification.

Replay a past bug against today's code. If the same assertions still fail, generate a minimal repair in an isolated workspace and verify it before review.

[SonarQube Cloud](https://sonarcloud.io/dashboard?id=Maheswar-Sah00_Antibody) · [CI](https://github.com/Maheswar-Sah00/Antibody/actions/workflows/sonar.yml) · [Hosted continuous checks](https://github.com/Maheswar-Sah00/Antibody/actions/workflows/continuous.yml)

## Check one project

Use Node 22.18+, Git and Docker. Start with a trusted local Git checkout that has a self-contained ESM index.js and test.js using node:test or the included AVA runner. No provider account is required.

    npm ci --ignore-scripts
    docker build -t antibody-check:v3 continuous

Create a local `projects.local.json` containing a JSON array such as `["/path/to/project"]`. Only list trusted checkouts. Direct checkout folders inside `runs/targets` are already available.

    npm run inspect -- /path/to/project --smoke
    npm run inspect -- /path/to/project

The sample tests up to three changes. The full command resumes from the same commit, so finished jobs are reused. The queue tests a copy of the committed files inside a container and never edits your checkout. See runs/project/COMMIT/summary.json for line numbers and individual changes that passed twice. Check whether each change is observable before adding tests. An unsupported baseline stops the investigation.

## Quick start

Use Node 22.18 or later, Git and Docker. The offline fixture needs no model account.

    npm ci --ignore-scripts
    npm run check
    npm test
    npm run demo

Open runs/report.html. To demonstrate recovery, run `npm run demo -- --stop-after-history` and then `npm run resume`. The first process exits deliberately with code 75. Omega resumes from its saved checkpoint. Completed stage artifacts are reused. External model calls have no exactly-once guarantee.

## Real Git investigations

    git clone https://github.com/sindresorhus/pretty-ms.git runs/targets/pretty-ms
    docker pull node:22-alpine
    npm run live -- discover runs/targets/pretty-ms
    npm run live -- run runs/targets/pretty-ms c501a70 HEAD
    npm run report

Open runs/index.html. Use `npm run live -- resume RUN-ID` for interrupted live runs.

For projects with related modules, supply the source and test paths as two comma-separated arguments. Include local dependencies explicitly.

    npm run live -- run ./shop FIX_SHA HEAD src/export.js,src/selection.js tests/export.test.js,tests/selection.test.js
    node tests/multi.integration.ts

The multi-file integration test creates a disposable Git history with two modules and two test files. Add --paid to attempt a real model repair of its buggy parent. Use only trusted public sources or repositories authorized for disclosure to the model provider.

## Live repairs

Install [Tirion](https://www.tirioncode.com/) and configure ANTHROPIC_API_KEY privately in .env. Configure Docker and local SonarQube before attempting a repair. Never commit credentials. The workflow may issue up to two paid generation tasks per matching incident.

    docker run -d --name antibody-sonar -p 127.0.0.1:19000:9000 -v antibody-sonar-data:/opt/sonarqube/data sonarqube:community
    docker pull sonarsource/sonar-scanner-cli:latest
    node src/live/bootstrap.ts
    npm run live -- run runs/targets/pretty-ms c501a70 "c501a70^"

Use the bootstrap command only after a fresh local Community instance is UP. It replaces the initial administrator password and stores local credentials in ignored .env.sonar. Keep raw runs private. Only publish reviewed, allowlisted evidence.

Omega checks the parent and fix using the same tests. It repeats the selected target and evaluates current HEAD separately. Tirion receives approved source modules and failure context. Tests run in a restricted Docker container with no network. The worker compares the candidate with the frozen tests, matches the scanner analysis to its exact Git revision, and checks that the generated patch recreates the scanned source. No automatic merge or push. Patches apply to the specified target only.

## Quality and limitations

GitHub Actions runs type checks and tests. For CI analysis of this project on SonarQube Cloud, set the repository variables SONAR_PROJECT_KEY and SONAR_ORGANIZATION and the repository secret SONAR_TOKEN. Disable automatic analysis before enabling CI scans. The local candidate gate and Cloud project gate are separate.

The base adapter expects Node-compatible ESM and node:test, without a build step. Source and test paths must exist at the compared revisions. Static similarity is a review lead. Historical failure matches are scoped to selected tests and can become invalid after a specification change. Missing evidence blocks promotion. A first local scan can have no new-code comparison.

## Earlier six-hour monitor

After cloning pretty-ms, run `node scripts/night.mjs`. It pins a copy of the runner, checks the upstream reference, and examines different historical fixes at ten-minute intervals over six hours. Runs are local. It logs case duration separately from polling time in runs/nightshift/events.jsonl. The same command resumes an interrupted shift. Do not run two copies. A historical repair demonstration is not a discovery of a new defect upstream.

## Find related regressions

When one adapter gets a fix, another adapter can still exhibit the old behavior. Antibody reuses the original assertions against modules with the same interface. Try the no-model example after installing dependencies and pulling node:22-alpine.

    node scripts/build-cases.mjs
    node src/live/scout.ts runs/lab/3 HEAD HEAD csv.js test.js > runs/scouted.json
    node scripts/discovery.mjs runs/scouted.json

Use a UTF-8 shell for redirection. Scout selects up to eight candidates from root-level JavaScript modules. Inspect the generated spec before enabling repairs. An identical function signature does not guarantee the same business rules. Confirm the shared contract with a maintainer. A CONFIRMED result means repeatable failure of the transferred assertions. CLEAN applies only to those tests.

Omega runs historian and investigator as separate branches. The historian requires a failing parent and passing fix. The investigator repeats the target and ranks sibling modules. The join requires both artifacts, retests the passing module, then reruns the mapped tests twice per sibling. Only the source import changes. The current adapter works with one literal relative import, self-contained modules and a root-level test. Missing dependencies or unstable results need investigation.

For a recovery demo, set ANTIBODY_STOP_AFTER=historian for one run. Exit 75 is intentional. Clear the variable and run the following with the UUID from the new runs folder.

    node scripts/discovery.mjs runs/scouted.json --resume RUN-UUID

Omega saves a synchronous checkpoint. The workflow reuses completed artifacts. A per-sibling journal blocks duplicate repair requests if a crash leaves a model call unresolved. Inspect partial repairs manually. Keep the spec and commits unchanged.

## Seven-hour shift

Complete the real Git and local repair setup above. Use a dedicated machine that stays awake. The plan includes paid model calls. Each job gets its own Omega workflow. The outer scheduler has no restart guarantee. An interrupted shift needs a fresh start for a continuous run.

    node scripts/build-cases.mjs
    node scripts/shift-v2.mjs examples/plan-v2.json
    node scripts/morning.mjs SHIFT-UUID
    node scripts/audit.mjs SHIFT-UUID

Open runs/shift-v2/SHIFT-UUID/morning.html locally. The 43 jobs start ten minutes apart. Twelve are seeded sibling experiments with two repairs enabled. The remaining jobs replay pretty-ms history against two known buggy parents, a pinned checkout and an intermediate revision. The historical pairs were preselected from successful validations in an earlier run. This measures replay and recovery, not prevalence in unseen projects. The scheduler logs 30-second heartbeats and flags gaps over 100 seconds. Review elapsed time separately from time inside jobs.

## Development disclosure

Codex led the initial implementation. Tirion was the primary coding tool for the second iteration, drafting the Omega discovery graph, sibling checks, case generation, scheduler, automatic candidate selection, dashboard and audit. Codex directed the work, reviewed and corrected drafts, integrated the components, tested recovery and prepared documentation. Runtime repairs use Tirion. SonarQube Community checks isolated candidate revisions and SonarQube Cloud analyzes the public project separately.

## December 20 evidence

[Hosted workflow](https://github.com/Maheswar-Sah00/Antibody/actions/runs/50595263440) · [Sanitized log](runs/night-shift.json)

The workflow ran unattended from 07:14:22 to 14:18:50 UTC across two consecutive Linux jobs. All 43 scheduled checks completed. The first and last check span 7 h 4 min 27 s. Time inside check subprocesses totaled 4 min 59 s. The remaining time was scheduled waiting and handoff. The second runner began checking 33.3 seconds after the first finished. Neither segment recorded a suspension. Each segment correctly reports false for the single-run seven-hour flag.

| Experiment | Result |
| --- | --- |
| 12 seeded sibling cases | 12 matching failures and 12 passing controls |
| 31 historical replays | 2 known bugs reproduced on their parents, 1 did not reproduce and 28 were inconclusive |
| Separate local repairs | 2 historical patches passed 58 and 59 tests. Two seeded patches passed 3 tests each. All four candidate revisions matched their passing local SonarQube analyses. |

The hosted run used check-only mode with no model credentials. The local shifts were interrupted by Windows standby. The repair receipts and a separate stop/resume test appear under separateLocalEvidence. No new upstream bug or automatic merge is claimed. Tirion development receipts include incomplete sessions whose drafts were subsequently corrected. To replay the hosted checks, manually dispatch the Antibody unattended regression shift workflow.

## Continuous investigations

Use a fresh checkout for a new run. This mode requires Docker, Node 22.18+, Git, local Tirion and SonarQube setup. Read the model and testing limits below first.

    npm ci --ignore-scripts
    docker build -t antibody-ava:6 legacy
    docker build -t antibody-check:v3 continuous
    node scripts/continuous-fetch.mjs
    node scripts/continuous-plan.mjs
    node scripts/continuous.mjs --smoke
    node scripts/continuous.mjs

The smoke test is four no-model investigations. For a recovery drill, set ANTIBODY_STOP_AFTER=investigator before its first launch. Exit 75 is deliberate. Clear the variable and repeat the smoke command. Compare events in runs/continuous/preflight/events.jsonl. Run **npm run morning** for a searchable offline report at runs/continuous/report/index.html. A live shift has separate state in runs/continuous/active. Workers dispatch immediately whenever either slot opens. They drain in-flight work after eight hours and stop earlier on exhaustion or a long heartbeat gap. Restarting reuses finished stages but starts a new time window. A partially started historical investigation requires review.

The hosted workflow uses two sequential four-hour jobs with disjoint queues. It disables model calls and does not create patches. Report the runner handoff separately. Local replay evidence must not be presented as hosted repairs.

A failure now requires matching expected and actual values across the parent and both target attempts. Historical reports from older revisions with matching names alone need review. A failing test with a changed expectation does not prove the same defect recurred.

The planner pins public code. It enumerates individual changes to operators, constants and return values, then interleaves the experiments with historical checks. Some date calculations run across daylight-saving and fractional-offset timezones. These are separate trials of the same mutation. The adapters run selected original test files in isolated containers with pinned source snapshots and separately installed runners. Their results apply to those tests and that environment only.

Each Omega job saves stage artifacts and a checkpoint. A passing baseline is required. KILLED means an assertion detected the injected change. SURVIVED means two executions passed despite it, possibly because the change is equivalent. A survivor is a test-review lead. NO_BASELINE, INCONCLUSIVE and UNSUPPORTED_OR_UNPROVEN need investigation. A memory ledger retains outcomes.

The paid workflow can invoke up to two Tirion repairs per known historical example (two examples), and at most one new boundary test in each of six eligible libraries. These are request limits. New tests must pass on the original and catch the change twice. Test patch review also requires a local candidate gate and matching revision. Patches stay local. No upstream writes or automatic merges. SonarQube Cloud checks Antibody separately.

Tirion drafted the continuous mutation generator, planner, Omega runner, result parser, test generator, memory code and unit tests. Codex integrated and corrected these components and implemented dispatch and verification glue. Some Tirion sessions wrote code before ending with a denied tool request.
