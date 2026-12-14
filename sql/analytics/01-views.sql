-- Sales trend: one row per sale month, sold units and net demo currency.
CREATE VIEW dw.SalesMonth AS
SELECT d.month_start, COUNT_BIG(*) AS sale_rows, SUM(CONVERT(bigint,f.quantity)) AS units,
       SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f JOIN dw.DimDate AS d ON d.date_key = f.sale_date_key
GROUP BY d.month_start;
GO
-- Category mix: one row per month and current product category.
CREATE VIEW dw.CategoryMonth AS
SELECT d.month_start,p.product_category,COUNT_BIG(*) AS sale_rows,
    SUM(CONVERT(bigint,f.quantity)) AS units,SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f JOIN dw.DimDate AS d ON d.date_key = f.sale_date_key
JOIN dw.DimProduct AS p ON p.product_key = f.product_key
GROUP BY d.month_start,p.product_category;
GO
-- Support workload by creation month and current status. Unresolved durations are unknown.
CREATE VIEW dw.TicketMonth AS
SELECT d.month_start,f.ticket_status,COUNT_BIG(*) AS tickets,
    AVG(CONVERT(decimal(19,2),f.resolution_days)) AS avg_resolution_days
FROM dw.FactServiceTickets AS f JOIN dw.DimDate AS d ON d.date_key = f.creation_date_key
GROUP BY d.month_start,f.ticket_status;
GO
-- Each monthly customer record carries equal weight. Day-level denominators are unavailable.
CREATE VIEW dw.ActivityMonth AS
SELECT d.month_start,COUNT_BIG(*) AS customer_months,
    AVG(CONVERT(decimal(19,2),f.avg_daily_steps)) AS avg_daily_steps,
    AVG(CONVERT(decimal(19,2),f.avg_sleep_hours)) AS avg_sleep_hours
FROM dw.FactHealthMetrics AS f JOIN dw.DimDate AS d ON d.date_key = f.month_date_key
GROUP BY d.month_start;
