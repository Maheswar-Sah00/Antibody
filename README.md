# Antibody

Replay a past bug against today's code. If the same assertions still fail, generate a minimal repair in an isolated workspace and verify it before review.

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

Use the bootstrap command only after a fresh local Community instance is UP. It replaces the initial administrator password and stores local credentials in ignored .env.sonar. Never publish the runs directory.

Omega checks the parent and fix using the same tests. It repeats the selected target and evaluates current HEAD separately. Tirion receives approved source modules and failure context. Tests run in a restricted Docker container with no network. The worker compares the candidate with the frozen tests, matches the scanner analysis to its exact Git revision, and checks that the generated patch recreates the scanned source. No automatic merge or push. Patches apply to the specified target only.

## Quality and limitations

GitHub Actions runs type checks and tests. For CI analysis of this project on SonarQube Cloud, set the repository variables SONAR_PROJECT_KEY and SONAR_ORGANIZATION and the repository secret SONAR_TOKEN. Disable automatic analysis before enabling CI scans. The local candidate gate and Cloud project gate are separate.

The base adapter expects Node-compatible ESM and node:test, without a build step. Source and test paths must exist at the compared revisions. Static similarity is a review lead. Historical failure matches are scoped to selected tests and can become invalid after a specification change. Missing evidence blocks promotion. A first local scan can have no new-code comparison.

## Unattended monitoring

After cloning pretty-ms, run `node scripts/night.mjs`. It pins a copy of the runner, checks the upstream reference, and examines different historical fixes at ten-minute intervals over six hours. Runs are local. It logs case duration separately from polling time in runs/nightshift/events.jsonl. The same command resumes an interrupted shift. Do not run two copies. A historical repair demonstration is not a discovery of a new defect upstream.
