# TechHealth — Data Platform

TechHealth is a SQL Server project for a fictional company that sells wellness devices, subscriptions and coaching. An operational database records the business. A transactional load turns it into a dimensional warehouse. A local web application, Data Studio, lets an operator inspect the schema, edit records, run SQL, refresh the warehouse and ask questions in plain English that become reviewable SQL.

All data is synthetic. The project runs on one machine and is meant for learning and demonstration.

![Ask AI with a reviewed query and its rows from SQL Server](docs/assets/studio-ask-ai.jpg)

## Overview

The fixture is small enough to check by hand: three customers, three products and six sale rows worth 284.74 in total. Sale `S002` is two straps at 20.00 with 10% off, or 36.00. That value is computed by the database, copied to the warehouse by the refresh, and included in January's 231.00. Every layer can be traced back to the same rows.

| Page in Data Studio | What it does |
|---|---|
| Overview | Current totals, last reconciled load |
| Schema Explorer | Tables, columns, keys and a relationship diagram, read from the SQL Server catalog |
| Tables | Browse, create, edit and delete operational rows. Sales can only be added |
| SQL Workspace | Saved examples, manual SQL and Ask AI, all read-only |
| Analytics | Monthly sales, category, support and activity views from the warehouse |
| ETL | Refresh the warehouse and read the load history |

## Architecture

```mermaid
flowchart LR
    B["Browser"] -- "session cookie, loopback only" --> N["Data Studio<br/>Node.js HTTP server"]
    N -- "writer login:<br/>row edits, refresh" --> O
    N -- "reader login:<br/>SELECT only" --> DB
    subgraph DB["One SQL Server database"]
        O["oltp<br/>10 operational tables"] --> E["etl<br/>refresh procedure, load history"]
        E --> D["dw<br/>6 dimensions, 5 facts, 4 views"]
    end
    N <--> I["Schema index<br/>local embeddings, SQLite"]
    N -- "question and schema context" --> M["Hosted language model"]
    M -- "SQL draft" --> N
```

The browser never connects to SQL Server. The server uses two restricted SQL logins: a reader that can only select, and a writer that can change permitted columns and call two procedures. Neither owns the database. The administrator login is used for installation and stays out of the running application.

## Operational model

```mermaid
erDiagram
    GeoLocation o|--o{ Customers : "location_id"
    Customers ||--o{ Sales : "user_id"
    Products ||--o{ Sales : "product_id"
    Customers ||--o{ Devices : "user_id"
    Customers ||--o{ HealthMetrics : "user_id"
    Customers ||--o{ Coach_Customer : "user_id"
    Coaches ||--o{ Coach_Customer : "coach_id"
    Customers ||--o{ Service_Tickets : "user_id"
    Devices o|--o{ Service_Tickets : "device_id + user_id"
    Customers {
        varchar user_id PK
        int location_id FK
        varchar subscription_type
    }
    Products {
        int product_key PK
        varchar product_id UK
        varchar product_category
    }
    Sales {
        varchar sale_id PK
        varchar user_id FK
        varchar product_id FK
        decimal unit_price
        int quantity
        decimal discount_applied
        decimal total_amount "computed"
    }
    Devices {
        varchar device_id PK
        varchar user_id FK
    }
    Service_Tickets {
        varchar ticket_id PK
        varchar user_id FK
        varchar device_id FK
        date resolution_date
    }
    HealthMetrics {
        varchar record_id PK
        varchar user_id FK
        date month_date
    }
    Coach_Customer {
        int id PK
        varchar coach_id FK
        varchar user_id FK
    }
```

The tenth table, `HealthMetricsAudit`, stores old and new step counts. It has no foreign key, so its history survives deletion of the source row.

The rules live in the database. A ticket can only name a device that belongs to the same customer, because its foreign key covers both `device_id` and `user_id`. A resolved ticket needs a resolution date. The sale amount is a persisted computed column, so no client can write a wrong total. Deleting a customer who has sales fails.

![Schema Explorer showing the composite key between tickets and devices](docs/assets/studio-schema.jpg)

## Warehouse and ETL

| Fact | One row per | Example measure |
|---|---|---|
| `FactSales` | sale row | net amount, units |
| `FactHealthMetrics` | customer and month | average daily steps |
| `FactDevices` | device, current state | lifetime steps |
| `FactServiceTickets` | support ticket | days to resolution |
| `FactCoachAssignment` | coaching assignment | none, rows are counted |

The dimensions are date, customer, product, coach, device and location. They hold current values only.

`etl.RefreshWarehouse` rebuilds the warehouse in one transaction. It takes an application lock so that two loads cannot overlap, reads a consistent snapshot of the operational tables, replaces dimensions and facts, and compares row counts and total sales with the source before it commits. A failed load leaves the previous warehouse in place and records the error. Running it twice gives the same business rows. The integer dimension keys are generated again on each load, so reports use business keys such as `user_id`.

A full rebuild suits this data size. It is simple to verify and handles source updates and deletes without extra logic.

[Column-level model, grains and mappings](docs/model.md)

## Natural language to SQL

The operator types a question such as *Which customers generated the highest net sales?*

1. **Find the relevant schema.** An embedding model running in the Studio process compares the question with 96 indexed descriptions of tables, relationships, business terms and examples. Keyword search runs beside it, and the two rankings are combined. The index holds schema metadata and no business rows.
2. **Draft the SQL.** The question and the selected schema go to a hosted model, `openai/gpt-oss-120b` on Groq by default. It returns SQL, an explanation and its assumptions, or asks for clarification.
3. **Validate.** A parser checks the draft against a limited SELECT grammar and the live catalog, then writes a new statement. SQL Server compiles it without running it.
4. **Review.** The operator reads the statement, edits it, or asks for a change in plain English. Any edit withdraws the approval and starts a new check.
5. **Run.** The approved text runs once under the read-only login.

Table rows and query results are not sent to the model. Questions, schema descriptions and the SQL being refined are, including any values typed into them.

[Retrieval, prompt, data boundary and limits in detail](docs/ask-ai.md)

## SQL safety

![Manual SQL joining sales with customers](docs/assets/studio-query.jpg)

Manual and generated SQL take the same path. Four separate controls apply:

- **Grammar.** Only one SELECT statement can be expressed. Writes, DDL, `EXEC`, system objects and other databases have no representation.
- **Catalog.** Every table and column must be on the allowlist, and joins must follow a real foreign key or a documented business key.
- **Rebuilt statement.** SQL Server receives SQL written from the parsed tree, with text and date values as parameters. The typed text is never executed.
- **Database permissions.** The reader login has no write or execute rights, whatever the application sends.

Queries stop after five seconds and show at most 100 rows. The server checks roles, sessions and approvals on every request, so calling the API directly gives no extra access.

## Technology

SQL Server 2022, Node.js 22 with its built-in HTTP server, and browser-native HTML, CSS and JavaScript. Runtime packages: `mssql`, `onnxruntime-node` and `@huggingface/tokenizers` for the local embedding model, and `sqlite-vec` for vector search. `playwright-core` drives the browser tests.

## Install and run

You need Bash, Git, Node.js 22.13 or later, Docker, `openssl`, 2 GB of free memory and about 6 GB of disk. Accepting the [SQL Server Developer licence](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-editions-and-components-2022?view=sql-server-ver16) is part of starting the container. An existing SQL Server 2022 instance also works. The [operations guide](docs/operations.md) covers that case.

**1. Get the code and start SQL Server.** Choose an administrator password with upper and lower case letters, digits and symbols.

```bash
git clone https://github.com/afnanadil2007-design/TechHealth-OLTP-System.git
cd TechHealth-OLTP-System
npm ci --ignore-scripts
umask 077

read -rsp 'SQL Server administrator password: ' TH_ADMIN_PASSWORD; echo
export TH_ADMIN_PASSWORD TH_ADMIN_USER=sa MSSQL_SA_PASSWORD="$TH_ADMIN_PASSWORD"
source scripts/sql-server.env
docker run --detach --name techhealth-sql \
  --env ACCEPT_EULA=Y --env MSSQL_PID=Developer --env MSSQL_SA_PASSWORD \
  --publish 127.0.0.1:11433:1433 --volume techhealth-sql-data:/var/opt/mssql \
  "$TECHHEALTH_SQL_IMAGE"
unset MSSQL_SA_PASSWORD
```

**2. Write the configuration.** This creates `.env` with random passwords for the two SQL logins and a hash of your Studio password. It stops if `.env` already exists.

```bash
read -rsp 'Studio operator password (14 characters or more): ' studio_password; echo
( set -o noclobber
  cat > .env <<EOF
TH_DB=TechHealth
TH_SQL_HOST=127.0.0.1
TH_SQL_PORT=11433
TH_SQL_TRUST_LOCAL=1
TH_UI_PORT=18742
TH_READ_PASSWORD=Th8_$(openssl rand -hex 24)
TH_WRITE_PASSWORD=Th8_$(openssl rand -hex 24)
TH_OPERATOR_HASH=$(printf '%s' "$studio_password" | npm run -s auth:hash)
EOF
)
unset studio_password
```

**3. Install the database, load the sample data and start.** SQL Server needs a short while on first start. Repeat `probe` until it answers.

```bash
npm run db -- probe
export TH_SETUP_TARGET=TechHealth
npm run db -- setup
npm run db -- seed
npm run db -- etl
npm run db -- verify
unset TH_ADMIN_PASSWORD TH_ADMIN_USER TH_SETUP_TARGET
npm start
```

Open http://127.0.0.1:18742 and sign in as `operator`. Everything except Ask AI now works, with no external service.

**4. Optional: turn on Ask AI.** The first two commands download a 23 MB embedding model and index the schema. They need no account.

```bash
npm run ai -- model
npm run ai -- index
```

For generation, put a provider key in a file with mode 0600 that contains `GROQ_API_KEY=...`, add `TH_LLM_KEY_FILE=/absolute/path/to/that/file` to `.env`, and restart Studio. `npm run ai -- check` confirms the key without sending a question. Without a key, saved and manual SQL keep working.

Daily start and stop, VS Code, `sqlcmd` and troubleshooting are in the [operations guide](docs/operations.md).

## Testing and evaluation

The [CI workflow](.github/workflows/sql-server.yml) installs SQL Server on a clean runner for every pull request and every push to `main`, and runs all of these except the live evaluation:

| Command | Covers |
|---|---|
| `npm test` | 27 tests: SQL grammar, name resolution, prompts, provider errors, passwords |
| `npm run test:retrieval` | 4 tests with the real embedding model |
| `npm run test:integration` | 27 tests on SQL Server: constraints, rollback, load failure and recovery, permissions, API and Ask AI approval |
| `npm run test:browser` | 2 full workflows in Chrome |
| `npm run eval:retrieval` | Retrieval measured on labelled questions |
| `npm run eval:live` | Real questions to the hosted model. Needs a key |

Schema retrieval and SQL generation are measured separately, since finding the right tables does not mean the SQL is right.

| Measurement, 26 December 2026 | Result |
|---|---|
| Needed tables found, 30 development questions | 98.3% |
| Needed tables found, 20 held-out questions | 89.2% |
| Unrelated questions declined, development and held-out | 4 of 4, 2 of 4 |
| Live SQL generation, 22 cases compared with known rows | 22 passed on commit `38e4198` |

The held-out questions were written after the last retrieval change and were not used to tune it, so 89.2% is the better estimate. The 22 live cases guided earlier fixes and are a regression check.

These are small sets on one small schema. They show how this build behaves and are not a general text-to-SQL benchmark. [Verification notes](docs/verification.md) and [evaluation details](docs/ask-ai.md#measured-behavior) give the methods.

## Engineering decisions

- **SQL Server.** The earlier academic model was written in T-SQL. SQL Server also provides the features this project relies on: enforced composite keys, snapshot isolation, application locks and separate logins with narrow permissions.
- **Separate operational and dimensional tables.** The normalized tables protect individual records. The warehouse gives reports stable names and a stated grain. Both live in one database, so the load is a single transaction and the two workloads share the same resources.
- **Full refresh.** At this size it is easy to verify and needs no special handling for source updates and deletes. Its cost grows with the data.
- **A parser in place of a keyword filter.** Blocking words such as `DROP` is easy to bypass and rejects harmless text. A small grammar costs more code and refuses some valid SQL, such as subqueries.
- **Local embeddings, hosted generation.** A small embedding model runs well on a laptop CPU and keeps the full catalog off the network. The large model that writes the SQL does not fit on the target machine.
- **Two kinds of search.** Vector search finds paraphrases such as "biggest spenders". Keyword search finds exact terms such as `discount_applied`.
- **SQLite for vectors.** SQL Server 2022 has no vector type. For 96 entries a file is enough and adds no server.
- **Review before execution.** A model can return valid SQL that answers a different question, and no automatic check can tell. The parser and the read-only login limit what can happen. The operator decides whether the query is the right one.

## Limitations

- Studio is a single-user tool on the loopback interface. It has no HTTPS, account management or hosted deployment.
- The warehouse keeps no history of changed attributes and loads everything each time.
- Valid SQL can still answer the wrong question. The review step depends on a person reading it.
- Generated SQL can differ between runs, and the free provider plan has daily and per-minute limits.
- Retrieval sometimes misses a table or declines a fair question that uses only product names, because row values are not indexed.
- The security review was done by the author. There was no independent audit.

## Repository layout

```text
app/            HTTP server, sessions, catalog, SQL compiler, row edits
app/ai/         schema index, embeddings, retrieval, model client, approval workflow
app/public/     browser interface
sql/oltp/       operational tables, trigger, procedure, sample data
sql/dw/         warehouse tables
sql/etl/        refresh procedure and load history
sql/analytics/  views and SQL exercises
scripts/        installation, index and evaluation commands
test/           unit, SQL Server, API, browser and evaluation sets
docs/           model, Ask AI, operations and verification
```

## Documentation

- [Data model and source history](docs/model.md)
- [Ask AI](docs/ask-ai.md)
- [Operations and demo steps](docs/operations.md)
- [Verification](docs/verification.md)
- [SQL exercises](sql/analytics/02-exercises.sql) and [reversible write practice](sql/analytics/03-operator-practice.sql)

A recorded walkthrough will be linked here when it is available.

The operational schema began as an earlier academic version of TechHealth, and the warehouse design follows a separate repository that contained only empty scripts. [Source history](docs/model.md#original-scripts-and-decisions) lists what was kept and what was rewritten. Released under the [MIT licence](LICENSE).
