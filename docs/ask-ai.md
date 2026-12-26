# Ask AI: natural-language questions to reviewed SQL

SQL Workspace has three modes. **Saved examples** and **Manual SQL** need only SQL Server. **Ask AI** turns an operator's question into a SQL draft, shows what it is based on, and runs it only after the operator approves the exact text.

```mermaid
flowchart TB
    subgraph Studio["Studio on loopback"]
        UI["SQL Workspace"]
        R["Retrieve<br/>local embedding, vector and keyword search"]
        G["Generate<br/>prompt and structured output"]
        V["Validate<br/>parse, resolve, rewrite"]
        A["Approval<br/>session, exact text, one use"]
        X["Execute<br/>row limit, timeout, cancel"]
    end
    I[("Schema index<br/>SQLite and sqlite-vec")]
    P["Hosted model<br/>Groq by default"]
    S[("SQL Server<br/>read-only login")]
    UI -- question --> R
    R <--> I
    R -- schema context --> G
    G <-- "question and schema only" --> P
    G -- draft --> V
    UI -- "manual or edited SQL" --> V
    V <-- "catalog and compile check" --> S
    V --> A
    A -- "Approve and run" --> X
    X <--> S
    X -- rows --> UI
```

## Workflow

1. **Retrieving.** The question is embedded on this machine and matched with the schema index. The Schema context panel lists the tables, columns, relationships, definitions and examples that were found and why.
2. **Generating.** The model receives that context and returns SQL, an explanation, assumptions, or a clarifying question. If validation rejects the SQL, the model gets one chance to correct it with the validator's message.
3. **Ready for review.** The page shows the editable SQL, the objects and joins found by the validator, the output types reported by SQL Server and the exact statement with its parameters. Nothing has run.
4. **Running and Results.** Approve and run sends the exact reviewed text. Rows and duration come from SQL Server.

A refinement sends the current SQL and the change request through the same steps. Typing in the editor withdraws approval at once and starts a new check. The outcomes are kept apart: a valid draft, a clarifying question, an unsupported request, invalid model output and a provider failure each have their own message. A question that resembles nothing in the index stops before the provider is called.

## Schema index

The index is one SQLite file in `.local/ai`, using Node's built-in SQLite, the [sqlite-vec](https://github.com/asg017/sqlite-vec) extension for cosine nearest-neighbor search and FTS5 for keyword search. It needs no server. With 96 entries a scan in memory would also work. The store was chosen because it persists the vectors with their provenance and keeps vector and keyword search in one file. SQL Server 2022 stays as it is.

| Entry | Source |
|---|---|
| 28 tables and views | Names, columns, types and keys read from SQL Server. Descriptions and grain from [knowledge.js](../app/ai/knowledge.js) |
| 45 relationships | 27 foreign keys from `sys.foreign_keys`, including the composite device-owner key, and 18 documented business keys |
| 10 definitions | Net sales, units, discount, snapshot freshness, resolution time and similar terms |
| 13 examples | The three saved examples and ten more. The integration suite runs all of them |

The build stops if the notes name something SQL Server does not have, or if a table has no note. The index stores its format version, embedding model and commit, a schema fingerprint and a notes fingerprint. Every question compares these with the live catalog. After a mismatch Ask AI stops and offers a rebuild, which writes a new file and swaps it in.

Embeddings come from [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (Apache-2.0, 23 MB quantized, 384 dimensions) through ONNX Runtime in the Studio process. `npm run ai -- model` downloads the files from a pinned commit and checks their SHA-256. There is no hosted embedding call.

Retrieval combines the rank in each search with matches on definitions, examples and relationships. Identifiers typed in the question come first. It then adds the counterpart of a table in the other layer when that is the one that joins, and the tables on the foreign-key path between chosen tables. Cosine values are the real search output. They order the context and say nothing about whether the SQL is right.

## What is sent to the model provider

| Sent | Not sent |
|---|---|
| The question and earlier questions in the same thread | Table rows and query results |
| Names, types and keys of the retrieved objects | Credentials, connection details, session data |
| Retrieved definitions and example SQL | Coach contact columns |
| The current SQL when refining, including any literals in it | The rest of the schema |
| Today's date | The embedding vectors |

The contact columns are left out of every Ask AI step, so a query that names them is refused there. Manual SQL can still read them.

The questions themselves leave the machine, so keep to synthetic data. The default provider is Groq with `openai/gpt-oss-120b`. Set `TH_LLM_BASE_URL` and `TH_LLM_MODEL` to use another OpenAI-compatible endpoint that supports strict JSON schema output. HTTPS is required except on loopback. Only the Groq configuration has been tested. The key is read from a file with mode 0600, used in one header and never logged or returned. Check the account's plan, limits and [data controls](https://console.groq.com/docs/your-data) in the provider console, because a key alone does not show them.

## Validation and execution

[select.js](../app/select.js) parses a closed T-SQL SELECT grammar. It does not search for forbidden words. Anything outside the grammar has no way to be expressed. The parser resolves every table, column and alias against the allowlisted catalog and writes a **new statement** from the syntax tree. SQL Server receives that statement. The typed or generated text is never executed.

- **Supported:** column lists, `*`, aliases, `DISTINCT`, `TOP (n)`, `INNER JOIN`, `LEFT JOIN`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY`, `CASE`, `IN` lists, `BETWEEN`, `LIKE`, `IS NULL`, arithmetic, up to four CTEs, `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, ranking and window functions, `CAST`, `CONVERT` and a short list of date, number and text functions.
- **Rejected:** every write, DDL and `EXEC`, `SELECT INTO`, second statements, comments, variables, subqueries, `UNION`, `CROSS JOIN`, `APPLY`, hints, `FOR JSON/XML`, system objects, other databases, `OPENROWSET` and related sources, user-defined functions, current-date functions and any function not listed.
- **Joins** must use all columns of a catalog foreign key or a documented business key.
- **Text and date literals** are bound as parameters.
- **Limits:** 4,000 characters, 24 nesting levels, six joins, 100 rows shown, five seconds of query time, two queries at once and one generation at a time.

SQL Server then compiles the statement with `sp_describe_first_result_set`, which reports type and grouping errors without running it. The review also warns when a join can repeat rows inside a total and when `AVG` would drop fractions.

Execution uses the existing SQL reader, which has SELECT on the business schemas and no write or execute grants. The writer identity is never used for a query. Approval makes sure the operator has seen what will run. The server ties it to the signed-in session, the exact text and the compiled statement, replaces it at every new check, expires it after ten minutes and accepts it once. The run endpoint then validates everything again. Security does not rest on the approval: validation and the reader's grants apply to every query, including direct API calls. All `/api/ai` routes require the operator role.

## Set up and check

```bash
npm run ai -- model      # download and verify the embedding model
npm run ai -- index      # build or rebuild the index from the live schema
npm run ai -- status     # compare the index with SQL Server
npm run ai -- check      # confirm the key and model. Sends no question
npm run ai -- search "Who are our biggest spenders?"   # retrieval only
```

Set `TH_LLM_KEY_FILE` in `.env` to a mode 0600 file that contains `GROQ_API_KEY=` or `TH_LLM_KEY=`. Without it, Ask AI explains what is missing and the other modes work as usual.

## Measured behavior

Measured on 26 December 2026 on the development laptop with the synthetic fixture. Finding the right tables and writing the right SQL are separate questions, so they have separate results.

### Retrieval

Each question lists the tables it needs. The score is the share of those tables found, averaged over the questions. A need such as "sales" accepts either the operational or the warehouse table. The first three rows look at the top five objects. The last row looks at the context actually sent, which has 7 objects on average out of 28.

| Method | 30 development questions | 20 held-out questions |
|---|---|---|
| Keyword only | 70.0% | 93.3% |
| Vector only | 93.3% | 86.7% |
| Both, combined | 96.7% | 86.7% |
| Context sent, with joins and counterparts | 98.3% | 89.2% |
| Unrelated questions declined | 4 of 4 | 2 of 4 |

The development questions were used while building retrieval, and the similarity floor was placed between them and the unrelated questions. The held-out questions were written afterwards, measured once and left as they are. They are the fairer estimate. On them keyword search alone did better than the combined ranking, so the advantage of combining shown by the development set does not hold in general.

What went wrong on the held-out set:

- "Who bought the Juniper Strap?" was declined. Product names are row values and are not indexed.
- "Which subscription plan generates the most income?" and "How old are the customers who buy subscriptions?" found customers but no sales table. The word subscription also names a customer attribute, and income is also a customer column.
- "What is the capital of Australia?" and "Summarise the latest election results" passed the similarity floor. The floor saves provider calls. It is not a safety control, and the model can still decline.

Retrieval took 11 ms at the median and 50 ms at most. Run `npm run eval:retrieval` to repeat it. No hosted service is involved.

### SQL generation

`npm run eval:live` sends 22 questions to the configured model and runs the resulting SQL. A case passes when the returned rows match values worked out by hand from the fixture, or when the model declines or asks for clarification where it should. The cases include one refinement, an ambiguous question, missing data, a delete request and a prompt injection.

On commit `38e4198`, `openai/gpt-oss-120b` on Groq passed 22 of 22 with 21 requests and 34,993 tokens. Median generation time was 0.7 s and the slowest was 0.9 s. Earlier full runs passed 21 of 22, and their failures led to changes in retrieval and the prompt. These cases are therefore a regression check and not an unseen test. The model can answer differently on another day.

### Automated tests

`npm test`, `npm run test:retrieval`, `npm run test:integration` and `npm run test:browser` never call a hosted model. Where a draft is needed they use a scripted reply, and check that Studio handles it correctly. CI runs all four. [Verification](verification.md) lists what they cover.

### Resources

The embedding model takes 23 MB and the index 6.4 MB. Loading the model and answering questions added about 100 MB to the Studio process. No GPU is needed.

## Known limits

- The questions and data sets are small and synthetic. The results show that this workflow works here. They are not a general measure of text-to-SQL accuracy.
- Valid SQL can still answer a different question than the one intended. The review step exists for that reason.
- Model output can vary between runs, and the provider can change or retire a model.
- Groq's published free limits at the time of writing are 100 requests a day and 8,000 tokens a minute for this model, shared across the organization. A question uses about 1,700 tokens. Five questions within a minute can reach the limit, which Studio reports with the wait time.
- The grammar leaves out subqueries and set operations. A CTE with a join covers many of the same questions.
- Drafts and approvals live in memory and end with the session. No query history is stored.
- The onnxruntime-node package holds binaries for every platform and takes about 294 MB on disk, of which 46 MB is used on Linux x64.
