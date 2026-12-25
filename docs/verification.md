# Verification

The [SQL Server workflow](../.github/workflows/sql-server.yml) installs an empty database on a standard Linux GitHub Actions runner. It uses the pinned SQL Server image and Node lockfile, independent SQL Server logins and loopback listeners. The [first full passing run](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/49342074634) ran commit `1edf67dd719b3a80ace79c0c90ab2cf6b0df1402` on SQL Server 16.0.4295.3 Developer, compatibility level 160, Node 22.23.5 and Chrome 158.0.8127.88. Follow the [workflow history](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/workflows/sql-server.yml) for checks on later revisions.

## Ask AI and SQL Workspace

The [Ask AI run](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/51790229940) passed every step on commit `d9d3b29`. CI has no provider key and uses a scripted model in place of the hosted one. Live model results are reported separately in [Ask AI](ask-ai.md#measured-behavior).

| Check | Evidence |
|---|---|
| `npm test` | 27 passed. SELECT grammar and rejections, name and join resolution, parameters, retrieval rules, prompt contents, provider errors and key file checks |
| `npm run test:retrieval` | 3 passed with the real embedding model and vector index |
| `npm run test:integration` | 26 passed on SQL Server. 13 cover the earlier database and API behavior. 13 cover Ask AI: operator-only access, approval bound to session and text, direct calls to the run endpoint, stale index, cancellation and typed failures |
| `npm run test:browser` | 2 passed in Chrome. The earlier Studio workflow, and Ask AI from index build to results, including refinement, edits that withdraw approval, rejected SQL, clarification, rate limit and cancel |
| Compiler fuzzing | A local 20-second run mutated valid statements 385,902 times. 9,243 were accepted and all were rewritten to the allowed SELECT form. The rest were rejected with a normal validation error. The script is not part of the repository |
| Security review | Self-review of the change, `npm audit` with no findings, and a search of the branch for key material. No independent review was done |

## First release

| Check | Evidence |
|---|---|
| `npm test` | 4 passed. SQL batch handling, bounded SELECT grammar, type validation and session expiry/throttling |
| Setup, seed and ETL CLI | Clean install succeeded. Repeating setup and seed refused the occupied target. ETL rebuilt and checked the expected facts |
| `npm run test:integration` | 12 passed. Constraints, rollback and audit, ETL rollback and retry, exclusivity, separate SQL identities, time limits and cancellation. API coverage includes all editable entities, append-only sale rows, viewer denial, pagination, row cap, login, Host/Origin, request limits, restart and connection failure |
| SQL exercises and client | Reader `sqlcmd` executed the analytical pack. Writer `sqlcmd` ran the rollback exercise and refresh. The January U001 sales filter returned S001 and S002. SQL Server reported six logical Sales reads and zero physical reads on that fixture |
| `npm run test:browser` | Chrome passed schema inspection, persisted CRUD and error handling, SQL example and write rejection, ETL, April analytics, responsive width, Escape and viewer/logout checks |
| Default name | The workflow also installs, seeds, loads and verifies `TechHealth`, the documented default. Runs before this check covered only `TechHealth_Test_*` names and missed a login and role name collision |
| Recovery and isolation | A second empty TechHealth test database reproduced the snapshot. The original test reader was denied access to the rebuild database |
| Package and source review | Lockfile install and npm audit passed. Gitleaks scanned the candidate source and both original repositories' relevant histories. Separate self-review covered source grain, data handling and runtime authority |

The initial snapshot held six sale rows, four health metric rows, three devices, three tickets and three coaching assignments. These 19 fact rows reconciled to 27 dimension rows, nine units and 284.74 in net demo currency. January, February and March produced 231.00, 45.00 and 8.74. Chrome appended one April sale, verified the initially empty April snapshot, then observed 40.00 in April and 324.74 across seven sales after refresh. The second refresh retained those values.

The [SQL-only run](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/49337798518) exposed an invalid server permission metadata assertion after four SQL test groups passed. The [first browser run](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/49341627357) passed SQL and API checks and found the schema filter's ambiguous accessible name. Both corrections were exercised in the full passing run.

The screenshots contain synthetic data from browser tests connected to real SQL Server. Download the images from the `techhealth-studio` run artifact during its retention period. The README embeds the SQL Workspace image and one Ask AI image from a live model session. Direct VS Code extension click-through is an owner action. Native backup/restore, formal accessibility certification and application access through a remote network were outside the verified run. Recovery here means successfully rebuilding a fresh synthetic database. SQL permissions on installed external data providers, linked servers and unrelated application databases depend on the target server's configuration. The test instance used neither linked servers nor external providers.
