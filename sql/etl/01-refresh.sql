CREATE TABLE etl.LoadRun (
    run_id bigint IDENTITY CONSTRAINT PK_LoadRun PRIMARY KEY,
    started_utc datetime2(3) NOT NULL,
    ended_utc datetime2(3) NULL,
    status varchar(10) NOT NULL CONSTRAINT CK_LoadRun_Status CHECK (status IN ('Running','Succeeded','Failed')),
    sales_rows bigint NULL, metric_rows bigint NULL, device_rows bigint NULL, ticket_rows bigint NULL,
    assignment_rows bigint NULL, dimension_rows bigint NULL, sales_total decimal(38,2) NULL,
    error_number int NULL, error_summary varchar(160) NULL
);
GO
CREATE PROCEDURE etl.RefreshWarehouse
AS
BEGIN
    SET NOCOUNT ON;
    IF @@TRANCOUNT <> 0 OR (2 & @@OPTIONS) = 2
        THROW 51100, 'Run the refresh in autocommit mode.', 1;
    SET XACT_ABORT ON;
    DECLARE @lock int, @run bigint;
    EXEC @lock = sys.sp_getapplock @Resource = N'TechHealth.WarehouseRefresh',
        @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = 0, @DbPrincipal = 'techhealth_writer';
    IF @lock < 0 THROW 51101, 'A warehouse refresh is already in progress.', 1;

    BEGIN TRY
        UPDATE etl.LoadRun SET status = 'Failed', ended_utc = SYSUTCDATETIME(),
            error_number = 51102, error_summary = 'Connection ended before the refresh completed.'
        WHERE status = 'Running';
        INSERT etl.LoadRun (started_utc,status) VALUES (SYSUTCDATETIME(),'Running');
        SET @run = SCOPE_IDENTITY();

        SET TRANSACTION ISOLATION LEVEL SNAPSHOT;
        BEGIN TRANSACTION;
        DELETE dw.FactCoachAssignment;
        DELETE dw.FactServiceTickets;
        DELETE dw.FactDevices;
        DELETE dw.FactHealthMetrics;
        DELETE dw.FactSales;
        DELETE dw.DimLocation;
        DELETE dw.DimDevice;
        DELETE dw.DimCoach;
        DELETE dw.DimProduct;
        DELETE dw.DimCustomer;
        DELETE dw.DimDate;

        INSERT dw.DimDate (date_key,calendar_date)
        SELECT CONVERT(int, CONVERT(char(8), day_value, 112)), day_value
        FROM (
            SELECT registration_date AS day_value FROM oltp.Customers
            UNION SELECT sale_date FROM oltp.Sales
            UNION SELECT month_date FROM oltp.HealthMetrics
            UNION SELECT purchase_date FROM oltp.Devices
            UNION SELECT last_sync_date FROM oltp.Devices
            UNION SELECT creation_date FROM oltp.Service_Tickets
            UNION SELECT resolution_date FROM oltp.Service_Tickets WHERE resolution_date IS NOT NULL
            UNION SELECT start_date FROM oltp.Coach_Customer
            UNION SELECT end_date FROM oltp.Coach_Customer WHERE end_date IS NOT NULL
        ) AS dates;
        INSERT dw.DimCustomer (user_id,age,gender,occupation,income_bracket,subscription_type,registration_date)
        SELECT user_id,age,gender,occupation,income_bracket,subscription_type,registration_date FROM oltp.Customers;
        INSERT dw.DimProduct (product_id,product_name,product_category)
        SELECT product_id,product_name,product_category FROM oltp.Products;
        INSERT dw.DimCoach (coach_id,first_name,last_name,specialization,experience_years,certification,region)
        SELECT coach_id,first_name,last_name,specialization,experience_years,certification,region FROM oltp.Coaches;
        INSERT dw.DimDevice (device_id,device_type,firmware_version,battery_life_days,sleep_tracking_enabled,
            heart_rate_monitoring_enabled,gps_enabled,notification_enabled)
        SELECT device_id,device_type,firmware_version,battery_life_days,sleep_tracking_enabled,
            heart_rate_monitoring_enabled,gps_enabled,notification_enabled FROM oltp.Devices;
        INSERT dw.DimLocation (location_id,city,state,country)
        SELECT location_id,city,state,country FROM oltp.GeoLocation;

        INSERT dw.FactSales (sale_id,customer_key,product_key,sale_date_key,customer_location_key,unit_price,
            quantity,discount_applied,total_amount,payment_method,subscription_plan,sales_channel,region,sales_rep_id)
        SELECT s.sale_id,c.customer_key,p.product_key,d.date_key,l.location_key,s.unit_price,
            s.quantity,s.discount_applied,s.total_amount,s.payment_method,s.subscription_plan,s.sales_channel,s.region,s.sales_rep_id
        FROM oltp.Sales AS s
        JOIN oltp.Customers AS source_customer ON source_customer.user_id = s.user_id
        LEFT JOIN dw.DimCustomer AS c ON c.user_id = s.user_id
        LEFT JOIN dw.DimProduct AS p ON p.product_id = s.product_id
        LEFT JOIN dw.DimDate AS d ON d.calendar_date = s.sale_date
        LEFT JOIN dw.DimLocation AS l ON l.location_id = source_customer.location_id;
        IF EXISTS (
            SELECT 1 FROM dw.FactSales AS f JOIN oltp.Sales AS s ON s.sale_id = f.sale_id
            JOIN oltp.Customers AS c ON c.user_id = s.user_id
            WHERE c.location_id IS NOT NULL AND f.customer_location_key IS NULL
        ) THROW 51103, 'A populated location could not be mapped.', 1;

        INSERT dw.FactHealthMetrics (record_id,customer_key,month_date_key,avg_heart_rate,avg_resting_heart_rate,
            avg_daily_steps,avg_sleep_hours,avg_deep_sleep_hours,avg_daily_calories,avg_exercise_minutes,
            avg_stress_level,avg_blood_oxygen,total_active_days,workout_frequency,achievement_rate)
        SELECT h.record_id,c.customer_key,d.date_key,h.avg_heart_rate,h.avg_resting_heart_rate,
            h.avg_daily_steps,h.avg_sleep_hours,h.avg_deep_sleep_hours,h.avg_daily_calories,h.avg_exercise_minutes,
            h.avg_stress_level,h.avg_blood_oxygen,h.total_active_days,h.workout_frequency,h.achievement_rate
        FROM oltp.HealthMetrics AS h
        LEFT JOIN dw.DimCustomer AS c ON c.user_id = h.user_id
        LEFT JOIN dw.DimDate AS d ON d.calendar_date = h.month_date;

        INSERT dw.FactDevices (device_key,customer_key,purchase_date_key,last_sync_date_key,
            sync_frequency_daily,active_hours_daily,total_steps_recorded,total_workouts_recorded,device_status)
        SELECT d.device_key,c.customer_key,p.date_key,s.date_key,v.sync_frequency_daily,
            v.active_hours_daily,v.total_steps_recorded,v.total_workouts_recorded,v.device_status
        FROM oltp.Devices AS v
        LEFT JOIN dw.DimDevice AS d ON d.device_id = v.device_id
        LEFT JOIN dw.DimCustomer AS c ON c.user_id = v.user_id
        LEFT JOIN dw.DimDate AS p ON p.calendar_date = v.purchase_date
        LEFT JOIN dw.DimDate AS s ON s.calendar_date = v.last_sync_date;

        INSERT dw.FactServiceTickets (ticket_id,customer_key,device_key,creation_date_key,resolution_date_key,
            ticket_status,resolution_days)
        SELECT t.ticket_id,c.customer_key,d.device_key,s.date_key,e.date_key,t.ticket_status,
            DATEDIFF(day,t.creation_date,t.resolution_date)
        FROM oltp.Service_Tickets AS t
        LEFT JOIN dw.DimCustomer AS c ON c.user_id = t.user_id
        LEFT JOIN dw.DimDevice AS d ON d.device_id = t.device_id
        LEFT JOIN dw.DimDate AS s ON s.calendar_date = t.creation_date
        LEFT JOIN dw.DimDate AS e ON e.calendar_date = t.resolution_date;
        IF EXISTS (
            SELECT 1 FROM dw.FactServiceTickets AS f JOIN oltp.Service_Tickets AS t ON t.ticket_id = f.ticket_id
            WHERE (t.device_id IS NOT NULL AND f.device_key IS NULL)
                OR (t.resolution_date IS NOT NULL AND f.resolution_date_key IS NULL)
        ) THROW 51104, 'A populated ticket device or date could not be mapped.', 1;

        INSERT dw.FactCoachAssignment (assignment_id,customer_key,coach_key,start_date_key,end_date_key)
        SELECT a.id,c.customer_key,k.coach_key,s.date_key,e.date_key
        FROM oltp.Coach_Customer AS a
        LEFT JOIN dw.DimCustomer AS c ON c.user_id = a.user_id
        LEFT JOIN dw.DimCoach AS k ON k.coach_id = a.coach_id
        LEFT JOIN dw.DimDate AS s ON s.calendar_date = a.start_date
        LEFT JOIN dw.DimDate AS e ON e.calendar_date = a.end_date;
        IF EXISTS (
            SELECT 1 FROM dw.FactCoachAssignment AS f JOIN oltp.Coach_Customer AS a ON a.id = f.assignment_id
            WHERE a.end_date IS NOT NULL AND f.end_date_key IS NULL
        ) THROW 51105, 'A populated coaching end date could not be mapped.', 1;

        DECLARE @sales bigint = (SELECT COUNT_BIG(*) FROM dw.FactSales),
            @metrics bigint = (SELECT COUNT_BIG(*) FROM dw.FactHealthMetrics),
            @devices bigint = (SELECT COUNT_BIG(*) FROM dw.FactDevices),
            @tickets bigint = (SELECT COUNT_BIG(*) FROM dw.FactServiceTickets),
            @assignments bigint = (SELECT COUNT_BIG(*) FROM dw.FactCoachAssignment),
            @total decimal(38,2) = (SELECT COALESCE(SUM(total_amount),0) FROM dw.FactSales);

        IF @sales <> (SELECT COUNT_BIG(*) FROM oltp.Sales)
            OR @metrics <> (SELECT COUNT_BIG(*) FROM oltp.HealthMetrics)
            OR @devices <> (SELECT COUNT_BIG(*) FROM oltp.Devices)
            OR @tickets <> (SELECT COUNT_BIG(*) FROM oltp.Service_Tickets)
            OR @assignments <> (SELECT COUNT_BIG(*) FROM oltp.Coach_Customer)
            OR @total <> (SELECT COALESCE(SUM(total_amount),0) FROM oltp.Sales)
            THROW 51106, 'Fact counts or sales totals failed reconciliation.', 1;

        UPDATE etl.LoadRun SET ended_utc = SYSUTCDATETIME(), status = 'Succeeded',
            sales_rows = @sales, metric_rows = @metrics, device_rows = @devices, ticket_rows = @tickets,
            assignment_rows = @assignments, sales_total = @total,
            dimension_rows = (SELECT COUNT_BIG(*) FROM dw.DimDate) + (SELECT COUNT_BIG(*) FROM dw.DimCustomer)
                + (SELECT COUNT_BIG(*) FROM dw.DimProduct) + (SELECT COUNT_BIG(*) FROM dw.DimCoach)
                + (SELECT COUNT_BIG(*) FROM dw.DimLocation) + (SELECT COUNT_BIG(*) FROM dw.DimDevice)
        WHERE run_id = @run;
        COMMIT;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK;
        IF @run IS NOT NULL
            UPDATE etl.LoadRun SET ended_utc = SYSUTCDATETIME(), status = 'Failed', error_number = ERROR_NUMBER(),
                error_summary = 'Refresh rolled back. See the database error returned to the caller.'
            WHERE run_id = @run;
        EXEC sys.sp_releaseapplock @Resource = N'TechHealth.WarehouseRefresh', @LockOwner = 'Session', @DbPrincipal = 'techhealth_writer';
        THROW;
    END CATCH;
    EXEC sys.sp_releaseapplock @Resource = N'TechHealth.WarehouseRefresh', @LockOwner = 'Session', @DbPrincipal = 'techhealth_writer';
    SELECT run_id,status,sales_rows,metric_rows,device_rows,ticket_rows,assignment_rows,dimension_rows,sales_total
    FROM etl.LoadRun WHERE run_id = @run;
END;
