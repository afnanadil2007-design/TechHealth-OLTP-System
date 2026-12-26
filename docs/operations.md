# Operations

Installation is described in the [README](../README.md#install-and-run). This guide explains what those commands do and covers daily use, SQL clients, the demo and troubleshooting.

## What installation does

- **Requirements.** Node.js 22.13 or later and SQL Server 2022 or later. SQL Server on Linux needs 2 GB of memory. Keep 6 GB of disk free for the image and data. [Microsoft prerequisites](https://learn.microsoft.com/en-us/sql/linux/install-upgrade/setup?view=sql-server-ver16).
- **Container.** It listens on 127.0.0.1:11433 only, and a named volume keeps the data. Anyone who can administer Docker can read the container's environment, including the administrator password.
- **`db -- setup`** creates the database at compatibility level 160 with snapshot isolation, then the objects, two database roles and two logins named after the database: `TechHealth_read` and `TechHealth_write`. `TH_SETUP_TARGET` must repeat the database name. Setup refuses an existing database or login.
- **`db -- seed`** adds the sample rows once, to an empty installation.
- **`db -- etl`** loads the warehouse. **`db -- verify`** runs the SQL exercises and the snapshot assertions on the freshly seeded data.
- **`.env`** holds the runtime logins and password hashes. Keep it at mode 0600. The administrator password does not belong in it.

If setup fails after creating the database, keep that database for diagnosis and install again under a new name.

**Existing SQL Server.** Skip Docker, set `TH_SQL_HOST`, `TH_SQL_PORT` and an administrator login that can create databases and logins. For a server with a trusted certificate leave `TH_SQL_TRUST_LOCAL` unset, so that the certificate is verified.

**Viewer account.** To add a read-only `viewer` sign-in, hash a second password and add it to `.env` as `TH_VIEWER_HASH`:

```bash
read -rsp 'Viewer password (14 characters or more): ' studio_password; echo
printf 'TH_VIEWER_HASH=%s\n' "$(printf '%s' "$studio_password" | npm run -s auth:hash)" >> .env
unset studio_password
```

## Daily use

```bash
docker start techhealth-sql
npm start
```

Stop Studio with **Ctrl+C** and SQL Server with `docker stop techhealth-sql`. The data stays in the volume. Restarting Studio signs everyone out. Studio binds to 127.0.0.1 and has no HTTPS, so keep it on this machine.

After a change to the database schema, run `npm run ai -- index`. Ask AI refuses to use an index that no longer matches.

## VS Code and SQL Server

Install Microsoft's **SQL Server (mssql)** extension. Run **MS SQL: Connect** and use `127.0.0.1,11433`, database `TechHealth`, and **SQL Login**. Use `TechHealth_read` for browsing, or `TechHealth_write` for the operator exercises. Enter the corresponding password securely. Keep encryption on. Trust the server certificate only when connecting to the dedicated loopback container with its local development certificate. Use `SELECT DB_NAME(), ORIGINAL_LOGIN();` to confirm identity and target. Expand the database in Object Explorer and inspect `oltp`, `dw` and `etl` under their visible object types. Optionally use **Schema Designer** to inspect relationships. [MSSQL extension](https://learn.microsoft.com/en-us/sql/tools/visual-studio-code-extensions/mssql/mssql-extension-visual-studio-code), [Schema Designer](https://learn.microsoft.com/en-us/sql/tools/visual-studio-code-extensions/mssql/mssql-schema-designer).

Run [analytics exercises](../sql/analytics/02-exercises.sql) with the reader. For a shell connection to the same Docker server with ODBC sqlcmd 18:

```bash
export SQLCMDPASSWORD="$(sed -n 's/^TH_READ_PASSWORD=//p' .env)"
docker exec --interactive --env SQLCMDPASSWORD techhealth-sql /opt/mssql-tools18/bin/sqlcmd \
  -S 127.0.0.1 -C -b -U TechHealth_read -d TechHealth -i /dev/stdin < sql/analytics/02-exercises.sql
unset SQLCMDPASSWORD
```

Under the writer profile, run the [reversible location insert and ETL example](../sql/analytics/03-operator-practice.sql) against the demo. The writer can select operational primary-key columns where needed for writes. Use the reader for broader inspection. Keep the bootstrap login out of both practice profiles. [Microsoft sqlcmd flags](https://learn.microsoft.com/en-us/sql/tools/sqlcmd/sqlcmd-utility).

## Demo

1. Sign in as `operator`. The initial snapshot has three customers, three products, six sale rows and 284.74 in net demo currency.
2. Open **Schema Explorer** and inspect `oltp.Service_Tickets` for the composite device-owner FK. Switch to `dw` and inspect `dw.FactSales` for product, customer, date and optional customer location.
3. Open **Tables**, select `oltp.GeoLocation` and create `Demo Ridge` with country `Exampleland`. Edit the city to `Demo Harbor`, reload to confirm persistence, then delete the row using the confirmation.
4. In **SQL Workspace**, run **Sales with product names**. The rows include `S001` and `S006`. Choose **Manual SQL**, run the statement shown, then try `DELETE FROM oltp.Sales` and read the rejection. Run the first exercise in VS Code to compare the same columns and rows.
5. Choose **Ask AI** and ask `Which customers generated the highest net sales?` Open **Schema context** and the exact statement, then **Approve and run**. U001 has 144.74, U002 has 95.00 and U003 has 45.00. Refine with `Only show the top two customers.`, review again and run.
6. In **Tables**, append to `oltp.Sales`: `sale_id=S-DEMO`, `user_id=U001`, `sale_date=2025-04-01`, `product_id=P-STRAP`, `unit_price=20.00`, `quantity=2`, payment `PayPal`, channel `Online`, region `North`, representative `R001`. Leave discount and plan blank. Filter Analytics to April 2025 and observe an empty snapshot. Refresh in **ETL**. Analytics now has one April row worth 40.00 and overall net sales of 324.74. Refresh again and check that both values persist.
7. Inspect the load history and sign out. A fresh demo database gives the original 284.74 baseline. `S-DEMO` is a one-time insert per seeded database.

## Start again with fresh data

Stop Studio and choose a new name such as `TechHealth_Demo_2`. Change `TH_DB` in `.env`, then run:

```bash
read -rsp 'SQL Server administrator password: ' TH_ADMIN_PASSWORD; echo
export TH_ADMIN_PASSWORD TH_ADMIN_USER=sa TH_SETUP_TARGET=TechHealth_Demo_2
npm run db -- setup && npm run db -- seed && npm run db -- etl
unset TH_ADMIN_PASSWORD TH_ADMIN_USER TH_SETUP_TARGET
npm start
```

The previous database is left alone. The integration and browser tests change data and refuse any database whose name does not start with `TechHealth_Test_`.

## Troubleshooting

- **Probe fails.** Check `docker ps --filter name=^/techhealth-sql$`, its local port mapping and the TLS settings. Use the dedicated instance's existing bootstrap password on restarts.
- **Setup or seed refuses the target.** Verify the database name, available storage and prior installation. Use a new TechHealth demo name for a fresh install. A setup error reports the source file and batch number.
- **Sign-in works but data fails.** Check runtime SQL passwords, database name and port. The login names are derived from the database name.
- **Refresh fails.** Check the recorded SQL error number in ETL history. A successful retry publishes a complete new snapshot. If a connection is cancelled mid-load, the next refresh marks its previously unfinished row as failed.
- **Ask AI is unavailable.** `npm run ai -- status` reports a missing or outdated index and `npm run ai -- check` tests the provider key. A rate limit message includes the wait time. Saved examples and manual SQL do not depend on either.
- **Browser missing.** Browser tests use installed Google Chrome. Set `TH_CHROME` to the executable path when needed. SQL verification can run without Chrome.
