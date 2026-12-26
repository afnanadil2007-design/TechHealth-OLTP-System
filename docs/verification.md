# Verification

The [SQL Server workflow](../.github/workflows/sql-server.yml) starts an empty SQL Server 2022 container on a GitHub-hosted Linux runner, installs the project and runs every automated check. It runs for each pull request and each push to `main`. The [run history](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/workflows/sql-server.yml) shows the result and exact versions for each commit.

## Automated checks

| Check | What it establishes |
|---|---|
| `npm test` (27) | SQL batch splitting, the SELECT grammar and its rejections, name and join resolution, parameters, prompt contents, provider errors, key file rules, password and session handling |
| `npm run test:retrieval` (4) | Retrieval with the real embedding model and vector index, on the development and held-out questions |
| `npm run test:integration` (27) | The database, API and Ask AI behavior described below, on SQL Server |
| `npm run test:browser` (2) | The Studio workflow and the Ask AI workflow in Chrome, at desktop and narrow widths |
| Installation | Setup, seed and load on an empty server, refusal to repeat setup or seed, the documented default name `TechHealth`, and a second independent database |
| `sqlcmd` | The SQL exercises as the reader, and the rollback exercise and refresh as the writer |
| `npm audit --audit-level=high` | No known high-severity advisory in the locked packages |

CI has no provider key. Tests that need a draft use a scripted reply. Live model results are in [Ask AI](ask-ai.md#measured-behavior).

## Database behavior

- **Totals.** Six sales, nine units and 284.74 in both schemas. January 231.00, February 45.00 and March 8.74.
- **Constraints.** Out-of-range ages, a missing plan, an unknown location, a ticket for another customer's device, a duplicate customer month and deletion of a customer with sales are each refused with the expected SQL Server error.
- **Audit.** Changing step counts for two months writes two audit rows, and rolling back removes them.
- **Refresh.** A new April sale appears only after a refresh and brings the total to 324.74. A second refresh gives the same result. Source updates and deletes carry over.
- **Failure.** An error raised in the middle of a load leaves the previous warehouse unchanged and is recorded in the load history. The next load succeeds.
- **Concurrency.** A refresh is refused while another holds the lock.
- **Permissions.** The reader cannot write, create objects or run the refresh. The writer cannot change the warehouse, the audit table or existing sales. A login for one database cannot open the other.

## Application behavior

- Every API route except sign-in needs a session. Row edits, refresh and Ask AI need the operator role, also when the API is called directly.
- Requests from another origin or host name are refused. Request size, sign-in attempts, query time, rows and concurrent queries are limited.
- An approval works once, for one session and one exact text. Editing, a newer check, a failed check or ten minutes ends it.
- Prompt injection can change a draft. It cannot change what the validator accepts or what the reader login may do.
- With no provider, no key or no index, Ask AI explains the problem and the other modes continue to work.

## Not covered

- The security review was a self-review. There was no independent review or penetration test.
- Backup and restore, HTTPS, remote access, several simultaneous operators and large data volumes were not tested.
- Accessibility was checked through labels, keyboard use and layout in the browser tests. There was no formal audit.
- The VS Code connection steps in the operations guide are not automated.
- Screenshots show a synthetic test database. The Ask AI image is from a live model session.
