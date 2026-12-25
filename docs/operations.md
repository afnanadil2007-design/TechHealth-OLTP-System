# Local setup and walkthrough

TechHealth needs Node.js 22.13+, a SQL Server 2022+ instance and an initial database creator with login management rights. Installation targets SQL Server compatibility level 160. Example ports are TCP 11433 for SQL Server and 18742 for Studio. Use an approved, isolated instance with encryption and sufficient storage. Reserve at least 6 GB free and 2 GB available memory before installing SQL Server on Linux, with additional disk room for the container and demo data. Developer edition is licensed for development and testing. [Microsoft prerequisites](https://learn.microsoft.com/en-us/sql/linux/install-upgrade/setup?view=sql-server-ver16), [Developer edition terms](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-editions-and-components-2022?view=sql-server-ver16).

## Start from the checkout

Run the following in Bash at the repository root. The Docker step is for the local isolated demo. With an existing approved instance, skip Docker and provide its host, port and bootstrap login. Leave certificate verification enabled for a remote server with a trusted certificate.

```bash
node --version
npm ci --ignore-scripts
umask 077

read -rsp 'Dedicated SQL Server bootstrap password: ' TH_ADMIN_PASSWORD
printf '\n'
export TH_ADMIN_PASSWORD TH_ADMIN_USER=sa
export MSSQL_SA_PASSWORD="$TH_ADMIN_PASSWORD"
source scripts/sql-server.env
docker run --detach --name techhealth-sql \
  --env ACCEPT_EULA=Y --env MSSQL_PID=Developer --env MSSQL_SA_PASSWORD \
  --publish 127.0.0.1:11433:1433 --volume techhealth-sql-data:/var/opt/mssql \
  "$TECHHEALTH_SQL_IMAGE"
unset MSSQL_SA_PASSWORD

export TH_DB=TechHealth TH_SQL_HOST=127.0.0.1 TH_SQL_PORT=11433 TH_SQL_TRUST_LOCAL=1
export TH_SETUP_TARGET="$TH_DB" TH_UI_PORT=18742
export TH_READ_PASSWORD="Th8!$(openssl rand -hex 24)"
export TH_WRITE_PASSWORD="Th8!$(openssl rand -hex 24)"
```

Choose a strong bootstrap password that meets SQL Server complexity requirements. The named volume persists the database and logins. Docker administrators can inspect the container environment. Leave an existing `techhealth-sql` container intact and use `docker start techhealth-sql` for later sessions.

```bash
npm run db -- probe
npm run db -- setup
npm run db -- seed
npm run db -- etl
npm run db -- verify
npm run ai -- model
npm run ai -- index
```

The `ai` commands download the pinned embedding model (23 MB) and index the schema for [Ask AI](ask-ai.md). Skip them if you only need the database, saved examples and manual SQL. If the server is still starting, repeat `probe` before running `setup`. Setup verifies the target name and rejects an existing database or runtime login. Seed runs once on an empty installation. If the first setup fails after database creation, preserve the database for diagnosis and choose a new dedicated demo name for a fresh attempt. The runner recognizes `GO` on its own line outside SQL literals and comments and stops at a failed batch. It accepts the source under `sql/` and uses its explicit order from [the database runner](../scripts/database.js). Use `sqlcmd -b` for queries and `GO` scripts outside that runner.

Set a separate operator password of at least 14 bytes. Optionally generate a viewer hash the same way and put it in `TH_VIEWER_HASH`. Keep bootstrap credentials out of the runtime environment and keep the real `.env` file mode 0600. The following block creates the file once.

```bash
read -rsp 'Studio operator password (14+ bytes): ' th_operator_input
printf '\n'
TH_OPERATOR_HASH=$(printf '%s' "$th_operator_input" | node scripts/password.js)
unset th_operator_input

(
  umask 077
  set -o noclobber
  {
    printf 'TH_DB=%s\nTH_SQL_HOST=%s\nTH_SQL_PORT=%s\nTH_SQL_TRUST_LOCAL=%s\nTH_UI_PORT=%s\n' \
      "$TH_DB" "$TH_SQL_HOST" "$TH_SQL_PORT" "$TH_SQL_TRUST_LOCAL" "$TH_UI_PORT"
    printf 'TH_READ_PASSWORD=%s\nTH_WRITE_PASSWORD=%s\nTH_OPERATOR_HASH=%s\n' \
      "$TH_READ_PASSWORD" "$TH_WRITE_PASSWORD" "$TH_OPERATOR_HASH"
  } > .env
)
unset TH_ADMIN_PASSWORD TH_ADMIN_USER
npm start
```

To use Ask AI, add `TH_LLM_KEY_FILE=/absolute/path` to `.env`, pointing at a mode 0600 file that contains the provider key, and run `npm run ai -- check`.

Open http://127.0.0.1:18742 and sign in as `operator` using the password entered above. With a configured viewer hash, the username is `viewer`. The browser receives an expiring HttpOnly SameSite cookie. HTTP is limited to loopback. Studio binds to that address, validates Host and mutation Origin, and uses separate SQL identities. Keep it on loopback.

## VS Code and SQL Server

Install Microsoft's **SQL Server (mssql)** extension. Run **MS SQL: Connect** and use `127.0.0.1,11433`, database `TechHealth`, and **SQL Login**. Use `TechHealth_read` for browsing, or `TechHealth_write` for the operator exercises. Enter the corresponding password securely. Keep encryption on. Trust the server certificate only when connecting to the dedicated loopback container with its local development certificate. Use `SELECT DB_NAME(), ORIGINAL_LOGIN();` to confirm identity and target. Expand the database in Object Explorer and inspect `oltp`, `dw` and `etl` under their visible object types. Optionally use **Schema Designer** to inspect relationships. [MSSQL extension](https://learn.microsoft.com/en-us/sql/tools/visual-studio-code-extensions/mssql/mssql-extension-visual-studio-code), [Schema Designer](https://learn.microsoft.com/en-us/sql/tools/visual-studio-code-extensions/mssql/mssql-schema-designer).

Run [analytics exercises](../sql/analytics/02-exercises.sql) with the reader. For a shell connection to the same Docker server with ODBC sqlcmd 18:

```bash
export SQLCMDPASSWORD="$TH_READ_PASSWORD"
docker exec --interactive --env SQLCMDPASSWORD techhealth-sql /opt/mssql-tools18/bin/sqlcmd \
  -S 127.0.0.1 -C -b -U "${TH_DB}_read" -d "$TH_DB" -i /dev/stdin < sql/analytics/02-exercises.sql
unset SQLCMDPASSWORD
```

Under the writer profile, run the [reversible location insert and ETL example](../sql/analytics/03-operator-practice.sql) against the demo. The writer can select operational primary-key columns where needed for writes. Use the reader for broader inspection. Keep the bootstrap login out of both practice profiles. The VS Code click-through is an owner action. [Microsoft sqlcmd flags](https://learn.microsoft.com/en-us/sql/tools/sqlcmd/sqlcmd-utility).

## Demo

1. Sign in as operator. The initial snapshot has three customers, three products, six sale rows and 284.74 in net demo currency.
2. Open **Schema Explorer** and inspect `oltp.Service_Tickets` for the composite device-owner FK. Switch to `dw` and inspect `dw.FactSales` for product, customer, date and optional customer location.
3. Open **Tables**, select `oltp.GeoLocation` and create `Demo Ridge` with country `Exampleland`. Edit the city to `Demo Harbor`, reload to confirm persistence, then delete the row using the confirmation.
4. In **SQL Workspace**, run **Sales with product names**. The rows include `S001` and `S006`. Choose **Manual SQL**, run the statement shown, then try `DELETE FROM oltp.Sales` and read the rejection. Run the first exercise in VS Code to compare the same columns and rows.
5. Choose **Ask AI** and ask `Which customers generated the highest net sales?` Open **Schema context** and the exact statement, then **Approve and run**. U001 has 144.74, U002 has 95.00 and U003 has 45.00. Refine with `Only show the top two customers.`, review again and run.
6. In **Tables**, append to `oltp.Sales`: `sale_id=S-DEMO`, `user_id=U001`, `sale_date=2025-04-01`, `product_id=P-STRAP`, `unit_price=20.00`, `quantity=2`, payment `PayPal`, channel `Online`, region `North`, representative `R001`. Leave discount and plan blank. Filter Analytics to April 2025 and observe an empty snapshot. Refresh in **ETL**. Analytics now has one April row worth 40.00 and overall net sales of 324.74. Refresh again and check that both values persist.
7. Inspect the load history and sign out. A fresh demo database gives the original 284.74 baseline. `S-DEMO` is a one-time insert per seeded database.

## Stop, rebuild and troubleshoot

Stop Studio with **Ctrl+C**. Stop the dedicated SQL Server with `docker stop techhealth-sql`. Resume with `docker start techhealth-sql`, then `npm start`. The volume retains data. A restarted Studio requires sign-in again.

To opt in to a fresh demo baseline, stop Studio, use a new name such as `TechHealth_Demo_2` for both `TH_DB` and `TH_SETUP_TARGET`, temporarily supply the bootstrap credentials, and run setup, seed and ETL for that name. Update `TH_DB` in `.env`, remove the bootstrap environment variables and restart. The older demo remains available for review. `TechHealth_Test_*` names are reserved for test runs.

- **Probe fails.** Check `docker ps --filter name=^/techhealth-sql$`, its local port mapping and the TLS settings. Use the dedicated instance's existing bootstrap password on restarts.
- **Setup or seed refuses the target.** Verify the database name, available storage and prior installation. Use a new TechHealth demo name for a fresh install. A setup error reports the source file and batch number.
- **Sign-in works but data fails.** Check runtime SQL passwords, database name and port. Studio returns a bounded error without connection details. The read and write logins are derived from the target name.
- **Refresh fails.** Check the recorded SQL error number in ETL history. Use direct SQL against the isolated demo to diagnose it. A successful retry publishes a complete new snapshot. If a connection is cancelled mid-load, the next refresh marks its previously unfinished row as failed.
- **Ask AI is unavailable.** `npm run ai -- status` reports a missing or outdated index and `npm run ai -- check` tests the provider key. A rate limit message includes the wait time. Saved examples and manual SQL do not depend on either.
- **Browser missing.** Browser tests use installed Google Chrome. Set `TH_CHROME` to the executable path when needed. SQL verification can run without Chrome.
