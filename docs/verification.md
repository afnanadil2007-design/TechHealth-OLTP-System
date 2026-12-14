# Verification

The [SQL Server workflow](../.github/workflows/sql-server.yml) builds an empty SQL Server 2022 database on a standard Linux GitHub Actions runner, installs the pinned Node lockfile, and uses separate SQL Server logins for its API, browser and SQL client checks. The image is pinned by digest. Network listeners use loopback during the run.

The first [SQL-only candidate run](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/49337798518) reported SQL Server 16.0.4295.3 Developer, compatibility 160, and installed and seeded the database. It reconciled six sales, four monthly wellness rows, three devices, three tickets and three coaching assignments to 19 facts, with 27 dimension rows and 284.74 in net sales. The SQL suite passed its fixture, transactional audit, failure/retry and lock tests. The final permission assertion used an invalid metadata probe and failed. Later candidate results determine release status.

| Check | Command |
|---|---|
| Unit checks and runtime package advisories | `npm test` and `npm audit --audit-level=high` |
| Fresh install | `npm run db -- setup`, `npm run db -- seed`, `npm run db -- etl` |
| SQL permissions, integrity and API | `npm run test:integration` on a freshly initialized `TechHealth_Test_*` database |
| Analytical execution and warehouse checks | `npm run db -- verify` and ODBC sqlcmd on `sql/analytics/02-exercises.sql` |
| Real browser | `npm run test:browser` on the test database with installed Chrome |
| Recovery | Install, seed and refresh a second unused test database |

The workflow records ephemeral test data only. Owner VS Code GUI confirmation is separate from the command-line SQL connection. See [the operations guide](operations.md) for the safe demo and recovery procedure.
