# TechHealth Data Platform

TechHealth models device retail, coaching and customer support using fictional records in SQL Server. The normalized operational schema holds individual business records and enforces their relationships. The warehouse reshapes those records into facts and dimensions for analysis, and the local Data Studio makes both layers visible.

```mermaid
flowchart LR
    subgraph SQLServer["One SQL Server database"]
        O["oltp · Operational tables"] --> E["etl · Validated refresh"]
        E --> D["dw · Facts and dimensions"]
        D --> A["dw · Analytical views"]
    end
    Studio["Local Data Studio and VS Code"] --- SQLServer
    Studio --- Ask["Ask AI: local schema index, hosted model, SQL validator"]
    Ask -- "approved SELECT, read-only login" --> SQLServer
```

A sale row records one product and customer. The fixture's S002 sale is two 20.00 straps discounted by 10%, for 36.00 in net demo currency. Its product and customer resolve to warehouse dimension keys on refresh. The sale joins the January total of 231.00. Adding another operational sale changes the warehouse only after refresh, and a rerun keeps one warehouse fact per sale ID.

## Database and Studio

The ten operational tables retain source business keys, explicit foreign keys and checks, date and decimal types and a transactional steps audit. Eight explicit operational indexes cover selected joins and filters. The warehouse has six dimensions and five facts. Its five grains are sale row, customer-month, current device, support ticket and coaching assignment. The schemas share one engine, storage and compute.

Each refresh rebuilds one consistent snapshot, validates fact counts and net sales, and commits it with the successful load receipt. A failed load leaves the previous snapshot available. Warehouse identity keys can change on rebuild. Current attributes replace older attributes.

Studio is a loopback Node.js application using the maintained `mssql` driver and browser-native HTML, CSS and JavaScript. It displays catalog-derived foreign keys, supports eligible operational CRUD and appends sale rows. A separate SQL reader runs saved SQL examples and custom SELECTs with joins, grouping, CTEs and window functions, all within a closed grammar and a row limit. The operator can refresh the warehouse through the same procedure used by the CLI. An optional viewer can browse and query with read-only application access.

## Ask a question in plain English

The operator can ask *Which customers generated the highest net sales?* and get an editable SQL draft. Studio finds the relevant tables with a local embedding model and a small vector index of the schema, and sends the question with that schema context to a hosted model. A parser checks every name and join in the draft and writes the statement that SQL Server will see. The operator reviews it, edits it or refines it in plain English, and approves the exact text before it runs under the read-only login. Table rows and results are never sent to the model. [How Ask AI works, its limits and its test results](docs/ask-ai.md).

![Ask AI showing a reviewed query and its rows from SQL Server](docs/assets/studio-ask-ai.jpg)

![SQL Workspace showing six synthetic sale rows returned from SQL Server](docs/assets/studio-query.jpg)

Both screenshots show Studio with synthetic data in SQL Server. The Ask AI draft came from the hosted model. The [model diagrams](docs/model.md) show the operational and warehouse relationships.

## Run locally

Use Node.js 22.13+ and an isolated SQL Server 2022+ development instance. The [operations guide](docs/operations.md) has the exact loopback container, secure bootstrap, VS Code and demo instructions.

```bash
npm ci --ignore-scripts
npm run db -- probe
npm run db -- setup
npm run db -- seed
npm run db -- etl
npm run db -- verify
npm run ai -- model
npm run ai -- index
npm start
```

Supply the bootstrap and runtime credentials before these commands as shown in the guide. Open http://127.0.0.1:18742. The two `ai` commands prepare the schema index and are only needed for Ask AI, which also needs a [model provider key](docs/ask-ai.md#set-up-and-check). Setup requires an unused database name. Seed requires an empty installation. Studio restarts preserve SQL data. Use **Ctrl+C** to stop Studio and the guide's fresh-target procedure to reproduce the original fixture.

## Model and verification

- [Data model, relationship diagrams, fact mappings and provenance](docs/model.md)
- [SQL exercises](sql/analytics/02-exercises.sql) and [reversible operator practice](sql/analytics/03-operator-practice.sql)
- [Runtime verification workflow](.github/workflows/sql-server.yml), [SQL and permission tests](test/integration.test.js), [API tests](test/api.test.js) and [browser walkthrough test](test/browser.test.js)

| Verified check | Result on the [first full passing candidate](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/actions/runs/49342074634) |
|---|---|
| `npm test` | 4 passed |
| SQL Server install, seed, refresh and recovery | Clean install and independent rebuild passed on SQL Server 2022 Developer |
| `npm run test:integration` | 12 SQL and API checks passed |
| sqlcmd and `npm run test:browser` | Reader queries, rollback exercise and end-to-end Studio walkthrough passed |

[Verification notes and current workflow runs](docs/verification.md).

This is a synthetic academic project. Runtime permissions are designed for the local demo and single-operator workflow. Historical warehouse versions, incremental ingestion, hosted deployment, clinical use and Power BI are outside its scope.
