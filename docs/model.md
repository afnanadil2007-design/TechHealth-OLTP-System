# Relational model and source provenance

The original TechHealth model combines wellness-device retail, subscription sales, coaching and support. Its monthly activity summaries are fictional. SQL Server hosts one database with `oltp`, `dw` and `etl` schemas. The layers share storage and compute.

## Operational relationships

```mermaid
erDiagram
    GeoLocation o|--o{ Customers : "optional registration location"
    Customers ||--o{ Sales : buys
    Products ||--o{ Sales : "sold product"
    Customers ||--o{ Devices : owns
    Customers ||--o{ HealthMetrics : "monthly summary"
    Customers ||--o{ Coach_Customer : receives
    Coaches ||--o{ Coach_Customer : provides
    Customers ||--o{ Service_Tickets : files
    Devices o|--o{ Service_Tickets : "optional device and owner"
```

| Table | Row and keys | Integrity and Studio access |
|---|---|---|
| Customers | One synthetic customer, PK `user_id` | Optional `location_id`, bounded age, subscription and gender domains from source. CRUD |
| GeoLocation | One city/state/country tuple, identity `location_id` | Unique tuple. State may be NULL. CRUD |
| Products | One product, identity `product_key` | Required unique `product_id` is the sales FK target and fixed after creation in Studio. CRUD |
| Sales | One priced product row, PK `sale_id` | Required customer and product, positive quantity, nonnegative unit price, optional 0–100% discount. Append-only in Studio |
| Devices | One device and its latest counters, PK `device_id` | Required customer and unique `(device_id,user_id)` for ticket ownership, sync date and nonnegative counters. CRUD |
| HealthMetrics | One customer-month, PK `record_id` | Unique `(user_id,month_date)`, month starts on day 1, bounded demo measurements. CRUD |
| HealthMetricsAudit | One committed change to a record's average daily steps, identity `audit_id` | Immutable in Studio. Stores record/customer keys, old and new numbers and UTC time. No FK to the source row so history survives source deletion |
| Coaches | One coach, PK `coach_id` | Descriptive fields and optional fictional contact fields. CRUD |
| Coach_Customer | One coach/customer start date, identity `id` | Required FKs, unique coach/customer/start, end date optional and ordered. CRUD |
| Service_Tickets | One support ticket, PK `ticket_id` | Required customer, optional device with composite owner FK, resolution date required only for resolved tickets. CRUD |

All operational FKs use restrictive deletes and updates. To remove a parent row, handle dependent records explicitly in SQL. Nullable FKs retain a legitimate absent value. Where an identity or natural PK identifies a row, Studio treats that identifier as immutable. One operator owns the demo session. Concurrent edits of the same field use last committed value. The UI sends changed fields only.

`oltp.ResolveServiceTickets` performs a single atomic update and propagates errors. It joins a caller's transaction when present. `oltp.trg_AuditUpdate_HealthMetrics` joins `inserted` and `deleted` by immutable `record_id` to avoid a multi-month fanout. Audit writes join the transaction and roll back with the source. `oltp.UserHealthSummary` retains the customer-month key and calls `CalculateWellnessScore`, a fictional three-input exercise. `oltp.MultinationalSalesSummary` groups sale totals by region and product. The simple view avoids indexed-view maintenance on every sale. The eight explicit operational indexes cover examples such as sales by customer/date, active coaching and support queues. SQL Server also builds indexes for PK and UNIQUE constraints.

## Warehouse relationships and grains

```mermaid
erDiagram
    DimCustomer ||--o{ FactSales : customer
    DimProduct ||--o{ FactSales : product
    DimDate ||--o{ FactSales : sale
    DimLocation o|--o{ FactSales : "current customer location"
    DimCustomer ||--o{ FactHealthMetrics : customer
    DimDate ||--o{ FactHealthMetrics : month
    DimCustomer ||--o{ FactDevices : owner
    DimDevice ||--o| FactDevices : device
    DimDate ||--o{ FactDevices : "purchase and last sync"
    DimCustomer ||--o{ FactServiceTickets : customer
    DimDevice o|--o{ FactServiceTickets : device
    DimDate ||--o{ FactServiceTickets : creation
    DimDate o|--o{ FactServiceTickets : resolution
    DimCustomer ||--o{ FactCoachAssignment : customer
    DimCoach ||--o{ FactCoachAssignment : coach
    DimDate ||--o{ FactCoachAssignment : "start date"
    DimDate o|--o{ FactCoachAssignment : "optional end date"
```

Date-role arrows for the same table pair represent separate FK columns where stated. Studio displays each named physical FK and its ordered columns.

| Dimension | Grain and source key | Warehouse key and mapping |
|---|---|---|
| DimDate | One distinct date observed in registration, sales, monthly metrics, devices, tickets or coaching | Integer `YYYYMMDD`; month grouping via `month_start`. Sparse calendar. Optional end and resolution dates stay NULL in facts |
| DimCustomer | One `Customers.user_id` | `customer_key`; current age, gender, occupation, income, plan and registration date |
| DimProduct | One `Products.product_id` | `product_key`; current label and category |
| DimCoach | One `Coaches.coach_id` | `coach_key`; current names, specialty, experience, certification and region. Contacts stay in OLTP |
| DimDevice | One `Devices.device_id` | `device_key`; type, firmware, battery rating and enabled features |
| DimLocation | One `GeoLocation.location_id` | `location_key`; city/state/country. Sales use the customer's location at extraction, which may be absent |

The five identity dimension keys are internal to a snapshot. Refreshes replace keys and current attributes. Date keys remain deterministic. This design keeps a current-state projection, with no slowly changing history or incremental watermark.

| Fact | Grain and unique business key | Measures, mappings and roles |
|---|---|---|
| FactSales | One operational `Sales.sale_id` | Joins customer, product, sale date and optional customer location. Net `total_amount` and units are additive across disjoint rows. `unit_price` and discount rate are non-additive. Sale region and plan preserve values on the transaction |
| FactHealthMetrics | One `HealthMetrics.record_id`, with unique warehouse customer and month | Copies monthly measurements. Means and rates are non-additive. Average across rows weights each customer-month equally. Active days sum as person-days across distinct customer-months |
| FactDevices | One current device from `Devices.device_id`, via unique `DimDevice.device_id` and PK `device_key` | Purchase and last-sync date roles, current customer and device. Lifetime counters describe the current device snapshot. Summing the same counter over multiple dates would double count activity |
| FactServiceTickets | One `Service_Tickets.ticket_id` | Current status, required creation date, optional device and resolution date. `DATEDIFF(day,creation_date,resolution_date)` remains NULL for unresolved tickets. Average duration uses resolved rows |
| FactCoachAssignment | One `Coach_Customer.id` | Factless assignment between coach and customer with start and optional end roles. Count distinct assignment rows. An open end represents an ongoing recorded relationship |

Sales net equals rounded line quantity × unit price × (1 − discount percent / 100). Missing discount means zero. The 2025 fixture includes a 100% discount, two distinct products sold to the same customer on one date and separating dates on January 31 and February 1. There is no order header or multi-line order ID in the original source. Aggregations count sale rows and separately sum units. Returns and negative prices are outside the source rules.

## Refresh and reconciliation

`etl.RefreshWarehouse` takes a database application lock under `techhealth_writer` before logging a run. It reads a consistent source snapshot, deletes facts before dimensions, rebuilds the dimensions and resolves the fact keys, then reconciles all five fact counts and the total net sales before commit. Required lookup failures hit NOT NULL or FK constraints. Optional lookups preserve source NULL, while missing mappings for supplied values fail the refresh. Success metadata commits alongside the new snapshot. Failures roll back data before writing a failed load row. The next lock holder flags a previously interrupted running row. The committed history includes load duration, facts, dimension rows and the net sales total. Concurrent SQL readers see committed versions through read-committed snapshot isolation.

The four analytical views use single fact grains and joins to unique dimension keys. The SQL exercises add line detail, plan revenue, rankings, cohort breakdowns, paired sleep and activity observations and assignment counts. As a worked example, S002 is two 20.00 straps with 10% off, or 36.00. January combines S001 (100.00), S002 (36.00) and S003 (95.00) for 231.00. S006 is 9.99 at 12.5% off, rounded to 8.74. All six initial rows total 284.74 across nine units. A new 40.00 April sale brings the refreshed total to 324.74. Repeating refresh preserves that total. A source update or delete appears in the next refresh.

## Original scripts and decisions

The original OLTP history remains in [commit 5865b9c](https://github.com/afnanadil2007-design/TechHealth-OLTP-System/tree/5865b9cda0d6ade0c0cd8d58afed3082ec388b72). The Windows export `TechHealthDB_Clean.sql` duplicated the operational objects and used a hard-coded old database. The canonical runner uses UTF-8 files and explicit SQL batches.

| Original OLTP script | Destination and decision |
|---|---|
| Tables.sql, Constraints.sql | [01-tables.sql](../sql/oltp/01-tables.sql). Retain all ten tables. Name constraints, consolidate repeated checks, use composite device ownership and enforce restrictive deletes |
| Indexes.sql | [01-tables.sql](../sql/oltp/01-tables.sql), [warehouse indexes](../sql/dw/01-model.sql). Retain or consolidate useful access paths. Remove overlapping copies and the indexed-view dependency |
| Functions.sql, Views.sql, Procedures.sql, Triggers.Sql | [02-programmability.sql](../sql/oltp/02-programmability.sql). Keep the function, two views, ticket resolution procedure and steps audit. Move row-local coaching date validation to a CHECK. Repair audit fanout and procedure error propagation |
| Data.sql | [03-demo.sql](../sql/oltp/03-demo.sql). Use a small deterministic fixture. The original contained real-looking sample contact attributes. Current demo uses fictional labels and reserved example email addresses |
| Analysis.sql | [02-exercises.sql](../sql/analytics/02-exercises.sql) and [warehouse views](../sql/analytics/01-views.sql). Give wellness its own ranking and keep sleep/activity pairs explicit |
| TechHealthDB_Clean.sql, nested README.md | Duplicate export and empty notes retired from the working tree. Both remain in Git history |

The original [warehouse commit b2c0490](https://github.com/afnanadil2007-design/TechHealth-Analytics-Data-Warehouse/tree/b2c04904728c3978ff42d2ed74c3487bf5a49186) had 11 empty schema files, 11 empty loaders and one empty analysis script. The original PNG shows core stars and coaching. It stays in the original repository as a historical asset. That repository's README lists four dimensions and four facts and describes execution paths that have no SQL at that revision. Its filenames list the six and five intended objects. The work here is newly implemented against the operational source. `dw/01-model.sql` completes every listed dimensional object, including location and coaching. `etl/01-refresh.sql` replaces per-object loads with one transactional procedure. The analytics views and exercises replace the empty analysis script. The old warehouse repository remains intact.
