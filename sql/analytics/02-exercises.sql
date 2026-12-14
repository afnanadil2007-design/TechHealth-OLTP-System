-- Row-level sale, product and date. Sale rows remain distinct even on the same day.
SELECT f.sale_id,d.calendar_date,p.product_name,f.quantity,f.total_amount
FROM dw.FactSales AS f JOIN dw.DimDate AS d ON d.date_key = f.sale_date_key
JOIN dw.DimProduct AS p ON p.product_key = f.product_key
ORDER BY d.calendar_date,f.sale_id;

-- Monthly sale rollups and cumulative net sales in demo currency.
SELECT month_start,sale_rows,units,net_sales,
    SUM(net_sales) OVER (ORDER BY month_start ROWS UNBOUNDED PRECEDING) AS running_net_sales
FROM dw.SalesMonth ORDER BY month_start;

-- Category rankings within a selected month, with ties preserved.
WITH ranked AS (
    SELECT product_category,net_sales,
        DENSE_RANK() OVER (ORDER BY net_sales DESC) AS sales_rank
    FROM dw.CategoryMonth WHERE month_start = '20250101'
)
SELECT product_category,net_sales,sales_rank FROM ranked ORDER BY sales_rank,product_category;

-- Which customers spend the most? Aggregate one row per customer, then rank.
SELECT TOP (10) c.user_id,SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f JOIN dw.DimCustomer AS c ON c.customer_key = f.customer_key
GROUP BY c.user_id ORDER BY net_sales DESC,c.user_id;

-- Revenue by plan at time of sale. NULL means no plan recorded on that sale.
SELECT subscription_plan,COUNT_BIG(*) AS sale_rows,SUM(total_amount) AS net_sales
FROM dw.FactSales GROUP BY subscription_plan ORDER BY net_sales DESC;

-- Current lifetime step counter by device type. Units are steps per device.
SELECT d.device_type,AVG(CONVERT(decimal(28,2),f.total_steps_recorded)) AS avg_lifetime_steps
FROM dw.FactDevices AS f JOIN dw.DimDevice AS d ON d.device_key = f.device_key
GROUP BY d.device_type ORDER BY avg_lifetime_steps DESC,d.device_type;

-- Customer-level means of synthetic monthly records. NULL stress does not enter its denominator.
SELECT TOP (10) user_id,AVG(CONVERT(decimal(19,2),avg_daily_steps)) AS mean_daily_steps,
    AVG(wellness_score) AS mean_wellness,AVG(avg_stress_level) AS mean_stress,
    AVG(avg_sleep_hours) AS mean_sleep_hours
FROM oltp.UserHealthSummary GROUP BY user_id ORDER BY mean_daily_steps DESC,user_id;

-- Separate ranking for the original wellness question. The synthetic score is a SQL exercise.
SELECT TOP (10) user_id,AVG(wellness_score) AS mean_wellness
FROM oltp.UserHealthSummary GROUP BY user_id ORDER BY mean_wellness DESC,user_id;

-- Income groups include one NULL bucket for customers with undisclosed income.
SELECT income_bracket,COUNT_BIG(*) AS customers FROM dw.DimCustomer
GROUP BY income_bracket ORDER BY customers DESC,income_bracket;

-- Ticket status totals and duration by creation month.
SELECT month_start,ticket_status,tickets,avg_resolution_days FROM dw.TicketMonth
ORDER BY month_start,ticket_status;

-- Distinct open-ended assignments per coach at the current warehouse snapshot.
SELECT c.coach_id,COUNT_BIG(*) AS open_ended_assignments
FROM dw.FactCoachAssignment AS a JOIN dw.DimCoach AS c ON c.coach_key = a.coach_key
WHERE a.end_date_key IS NULL GROUP BY c.coach_id ORDER BY c.coach_id;

-- Rank customers with measured stress by mean reported level. This is fictional wellness data.
SELECT TOP (10) user_id,AVG(avg_stress_level) AS mean_stress
FROM oltp.UserHealthSummary GROUP BY user_id
HAVING COUNT(avg_stress_level)>0 ORDER BY mean_stress DESC,user_id;

-- Paired per-customer averages for exploratory plotting. Each row is one customer.
SELECT user_id,AVG(avg_sleep_hours) AS mean_sleep_hours,
    AVG(CONVERT(decimal(19,2),avg_daily_steps)) AS mean_daily_steps
FROM oltp.UserHealthSummary GROUP BY user_id ORDER BY mean_daily_steps DESC,user_id;
