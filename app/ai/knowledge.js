import { examples } from '../query.js';

// Business meaning only. Columns, types, keys and foreign keys come from SQL Server when the index is built,
// and the build fails if a name here is missing from the catalog. Sources: docs/model.md and the sql/ files.
export const objects = {
  'oltp.Customers': 'One operational customer: age, gender, occupation, income bracket, registration date, current subscription plan and optional home location. Customers are identified by user_id and have no name columns.',
  'oltp.GeoLocation': 'City, state and country places where customers live.',
  'oltp.Products': 'Product catalogue of items sold, with product name and category. Categories in the synthetic data are Device, Accessory and Subscription.',
  'oltp.Sales': 'One live operational sale row: customer, product, date, unit price, quantity, discount percent, net total amount, payment method, sales channel and region. Orders and purchases as recorded now.',
  'oltp.Devices': 'One wearable device owned by a customer, with type, firmware, battery life, latest lifetime step and workout counters, last sync and status (Active, Inactive, Retired).',
  'oltp.HealthMetrics': 'One customer-month of wellness measurements: heart rate, steps, sleep, calories, exercise minutes, stress and activity.',
  'oltp.HealthMetricsAudit': 'Audit trail of committed changes to average daily steps, with old value, new value and time.',
  'oltp.Coaches': 'Wellness coaches with specialization, years of experience, certification and region.',
  'oltp.Coach_Customer': 'Coaching assignments linking a coach to a customer from a start date. A NULL end_date means the assignment is ongoing.',
  'oltp.Service_Tickets': 'Live customer support tickets and issues, with status (Open, In Progress, Resolved), creation date, resolution date and optional device.',
  'oltp.MultinationalSalesSummary': 'Operational sales totals grouped by sale region and product.',
  'oltp.UserHealthSummary': 'Customer-month wellness summary joining customer attributes to steps, sleep, stress and a synthetic wellness score.',
  'dw.DimDate': 'Warehouse calendar of dates that occur in the data. Use calendar_date for days and month_start for months and years.',
  'dw.DimCustomer': 'Warehouse customer dimension with current age, gender, occupation, income bracket, subscription plan and registration date. Report customers by user_id.',
  'dw.DimProduct': 'Warehouse product dimension with product name and category.',
  'dw.DimCoach': 'Warehouse coach dimension with name, specialization, experience and region.',
  'dw.DimDevice': 'Warehouse device dimension with device type, firmware, battery life and enabled features.',
  'dw.DimLocation': 'Warehouse location dimension with the city, state and country where a customer lives.',
  'dw.FactSales': 'Warehouse sales fact, one row per sale. total_amount is net sales revenue after discount. Holds quantity, unit price, payment method, sales channel, region and plan at time of sale.',
  'dw.FactHealthMetrics': 'Warehouse wellness fact, one row per customer and month, with steps, sleep, heart rate, stress and active days.',
  'dw.FactDevices': 'Warehouse device usage fact, one row per current device, with lifetime step and workout counters, purchase date, last sync date and status.',
  'dw.FactServiceTickets': 'Warehouse support ticket fact, one row per ticket, with status, creation date, resolution date and resolution_days.',
  'dw.FactCoachAssignment': 'Warehouse coaching assignment fact, one row per coach and customer assignment. A NULL end_date_key means ongoing.',
  'dw.SalesMonth': 'Monthly sales trend: one row per month with sale rows, units sold and net sales.',
  'dw.CategoryMonth': 'Monthly sales by product category: one row per month and category with units and net sales.',
  'dw.TicketMonth': 'Monthly support workload: one row per creation month and ticket status with ticket count and average resolution days.',
  'dw.ActivityMonth': 'Monthly activity: one row per month with the mean daily steps and mean sleep hours across customers.',
  'etl.LoadRun': 'Warehouse refresh history: each ETL load with start, end, status, row counts and reconciled sales total.',
};

// Contact fields are left out of the index, the prompt and generated SQL.
export const withheld = new Set(['oltp.Coaches.contact_email','oltp.Coaches.contact_number']);

export const definitions = [
  { name:'Net sales',objects:['dw.FactSales'],
    text:'Net sales, also called revenue, turnover, income from sales or customer spend, is SUM(total_amount). Each total_amount is unit price times quantity after the discount percent, in demo currency.' },
  { name:'Units sold',objects:['dw.FactSales'],text:'Units sold is SUM(quantity). The number of sales or purchases is COUNT(*) of sale rows. There is no order header.' },
  { name:'Discount',objects:['dw.FactSales'],text:'discount_applied is a percentage from 0 to 100 and NULL means no discount. Discount value is SUM(unit_price * quantity) minus SUM(total_amount).' },
  { name:'Warehouse snapshot',objects:['dw.FactSales','etl.LoadRun'],
    text:'The dw warehouse holds the last successful ETL refresh. New operational rows appear in dw only after a refresh. Use dw for analysis, trends and rankings.' },
  { name:'Operational data',objects:['oltp.Sales'],
    text:'The oltp schema holds live operational records as they are right now. Use oltp when the question says operational, live, current source rows or not yet refreshed.' },
  { name:'Resolution time',objects:['dw.FactServiceTickets'],
    text:'Time to resolve or close a support ticket is resolution_days, which is NULL until the ticket is Resolved. Averages therefore use resolved tickets only.' },
  { name:'Unresolved tickets',objects:['oltp.Service_Tickets'],text:"An unresolved or outstanding ticket has status Open or In Progress. An open ticket has ticket_status = 'Open'." },
  { name:'Active coaching',objects:['oltp.Coach_Customer','dw.FactCoachAssignment'],text:'A coaching assignment is active or ongoing while its end date is NULL.' },
  { name:'Monthly averages',objects:['dw.FactHealthMetrics'],
    text:'Health measurements are monthly averages per customer. Averaging them weights each customer-month equally. Do not sum averages.' },
  { name:'Customer location',objects:['dw.DimLocation','dw.FactSales'],text:'FactSales.region is the sales region of the transaction. The city or country where the customer lives comes from DimLocation and can be missing, so use a LEFT JOIN.' },
];

export const vetted = [
  { question:'List sales with their dates and product names',sql:examples.sales.text },
  { question:'Net sales by product category for all months',sql:examples.category.text },
  { question:'Running total of net sales by month',sql:examples.running.text },
  { question:'Net sales by subscription plan at the time of sale',sql:`SELECT f.subscription_plan, COUNT(*) AS sale_rows, SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f
GROUP BY f.subscription_plan
ORDER BY net_sales DESC` },
  { question:'Best selling category in each month',sql:`WITH ranked AS (
  SELECT m.month_start, m.product_category, m.net_sales,
    RANK() OVER (PARTITION BY m.month_start ORDER BY m.net_sales DESC) AS sales_rank
  FROM dw.CategoryMonth AS m
)
SELECT r.month_start, r.product_category, r.net_sales
FROM ranked AS r
WHERE r.sales_rank = 1
ORDER BY r.month_start` },
  { question:'Sales in a date range by payment method',sql:`SELECT f.payment_method, SUM(f.total_amount) AS net_sales
FROM dw.FactSales AS f
JOIN dw.DimDate AS d ON d.date_key = f.sale_date_key
WHERE d.calendar_date >= '2025-02-01' AND d.calendar_date < '2025-04-01'
GROUP BY f.payment_method
ORDER BY net_sales DESC` },
  { question:'Average lifetime steps by device type',sql:`SELECT v.device_type, AVG(CAST(f.total_steps_recorded AS decimal(19,2))) AS avg_lifetime_steps
FROM dw.FactDevices AS f
JOIN dw.DimDevice AS v ON v.device_key = f.device_key
GROUP BY v.device_type
ORDER BY avg_lifetime_steps DESC` },
  { question:'Customers without a registered device',sql:`SELECT c.user_id
FROM oltp.Customers AS c
LEFT JOIN oltp.Devices AS d ON d.user_id = c.user_id
WHERE d.device_id IS NULL
ORDER BY c.user_id` },
  { question:'Support tickets with the device they concern',sql:`SELECT t.ticket_id, t.ticket_status, d.device_type
FROM oltp.Service_Tickets AS t
LEFT JOIN oltp.Devices AS d ON d.device_id = t.device_id AND d.user_id = t.user_id
ORDER BY t.ticket_id` },
  { question:'Customers by income bracket',sql:`SELECT c.income_bracket, COUNT(*) AS customers
FROM dw.DimCustomer AS c
GROUP BY c.income_bracket
ORDER BY customers DESC` },
  { question:'Average sleep and stress per customer',sql:`SELECT c.user_id, AVG(f.avg_sleep_hours) AS mean_sleep_hours, AVG(f.avg_stress_level) AS mean_stress
FROM dw.FactHealthMetrics AS f
JOIN dw.DimCustomer AS c ON c.customer_key = f.customer_key
GROUP BY c.user_id
ORDER BY c.user_id` },
  { question:'Operational sales that the warehouse has not loaded yet',sql:`SELECT s.sale_id, s.sale_date, s.total_amount
FROM oltp.Sales AS s
LEFT JOIN dw.FactSales AS f ON f.sale_id = s.sale_id
WHERE f.sale_id IS NULL
ORDER BY s.sale_id` },
  { question:'When did the warehouse last refresh successfully',sql:`SELECT TOP (1) r.run_id, r.ended_utc, r.sales_total
FROM etl.LoadRun AS r
WHERE r.status = 'Succeeded'
ORDER BY r.run_id DESC` },
];
