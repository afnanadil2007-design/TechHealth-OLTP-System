-- Real client output includes logical reads. Check the plan before inferring an index seek.
SET STATISTICS IO ON;
SELECT sale_id,sale_date,total_amount
FROM oltp.Sales
WHERE user_id='U001' AND sale_date >= '20250101' AND sale_date < '20250201'
ORDER BY sale_date,sale_id;
SET STATISTICS IO OFF;
