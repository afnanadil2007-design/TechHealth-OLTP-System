CREATE FUNCTION oltp.CalculateWellnessScore (
    @avg_daily_steps int, @avg_exercise_minutes int, @avg_sleep_hours decimal(3,1)
)
RETURNS decimal(14,3)
AS
BEGIN
    RETURN (@avg_daily_steps / 10000.0 + @avg_exercise_minutes / 60.0 + @avg_sleep_hours / 8.0) / 3.0;
END;
GO
CREATE VIEW oltp.MultinationalSalesSummary AS
SELECT region, product_id, SUM(total_amount) AS TotalSales, COUNT_BIG(*) AS row_count
FROM oltp.Sales
GROUP BY region, product_id;
GO
CREATE VIEW oltp.UserHealthSummary AS
SELECT c.user_id, h.month_date, c.age, c.occupation, c.income_bracket,
       h.avg_heart_rate, h.avg_daily_steps, h.avg_sleep_hours, h.avg_stress_level,
       oltp.CalculateWellnessScore(h.avg_daily_steps, h.avg_exercise_minutes, h.avg_sleep_hours) AS wellness_score
FROM oltp.Customers AS c
JOIN oltp.HealthMetrics AS h ON c.user_id = h.user_id;
GO
CREATE PROCEDURE oltp.ResolveServiceTickets @updateDate date, @updateTicketStatus varchar(50)
AS
BEGIN
    SET NOCOUNT ON;
    IF @updateDate IS NULL OR @updateTicketStatus IS NULL OR @updateTicketStatus NOT IN ('Open','In Progress')
        THROW 51001, 'Provide a resolution date and an unresolved ticket status.', 1;

    -- One statement is atomic and joins any caller-owned transaction.
    UPDATE oltp.Service_Tickets
    SET ticket_status = 'Resolved', resolution_date = @updateDate
    WHERE ticket_status = @updateTicketStatus AND resolution_date IS NULL;
    SELECT @@ROWCOUNT AS resolved_count;
END;
GO
CREATE TRIGGER oltp.trg_AuditUpdate_HealthMetrics
ON oltp.HealthMetrics
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF UPDATE(record_id)
        THROW 51002, 'Health metric record keys are immutable.', 1;
    INSERT oltp.HealthMetricsAudit (record_id, user_id, old_value, new_value)
    SELECT i.record_id, i.user_id, d.avg_daily_steps, i.avg_daily_steps
    FROM inserted AS i
    JOIN deleted AS d ON d.record_id = i.record_id
    WHERE d.avg_daily_steps <> i.avg_daily_steps;
END;
