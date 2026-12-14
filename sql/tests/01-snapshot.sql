-- Check committed warehouse state against its own successful load.
-- Current OLTP may have changed since that load.
DECLARE @run bigint = (SELECT MAX(run_id) FROM etl.LoadRun WHERE status='Succeeded');
IF @run IS NULL THROW 51203, 'No successful warehouse snapshot exists.', 1;
IF EXISTS (
    SELECT 1 FROM etl.LoadRun WHERE run_id=@run AND (
       sales_rows <> (SELECT COUNT_BIG(*) FROM dw.FactSales)
       OR metric_rows <> (SELECT COUNT_BIG(*) FROM dw.FactHealthMetrics)
       OR device_rows <> (SELECT COUNT_BIG(*) FROM dw.FactDevices)
       OR ticket_rows <> (SELECT COUNT_BIG(*) FROM dw.FactServiceTickets)
       OR assignment_rows <> (SELECT COUNT_BIG(*) FROM dw.FactCoachAssignment)
       OR sales_total <> (SELECT COALESCE(SUM(total_amount),0) FROM dw.FactSales)
       OR dimension_rows <> (SELECT COUNT_BIG(*) FROM dw.DimDate) + (SELECT COUNT_BIG(*) FROM dw.DimCustomer)
          + (SELECT COUNT_BIG(*) FROM dw.DimProduct) + (SELECT COUNT_BIG(*) FROM dw.DimCoach)
          + (SELECT COUNT_BIG(*) FROM dw.DimLocation) + (SELECT COUNT_BIG(*) FROM dw.DimDevice)
    )
) THROW 51204, 'Current warehouse counts or total differ from the successful load.', 1;
IF EXISTS (
    SELECT 1 FROM sys.foreign_keys
    WHERE SCHEMA_NAME(schema_id) IN ('oltp','dw') AND (is_disabled=1 OR is_not_trusted=1)
) THROW 51205, 'A TechHealth foreign key is disabled or untrusted.', 1;

SELECT run_id,sales_rows,metric_rows,device_rows,ticket_rows,assignment_rows,dimension_rows,sales_total
FROM etl.LoadRun WHERE run_id=@run;
