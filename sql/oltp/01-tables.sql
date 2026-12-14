CREATE TABLE oltp.GeoLocation (
    location_id int IDENTITY(1,1) CONSTRAINT PK_GeoLocation PRIMARY KEY,
    city varchar(100) NOT NULL,
    state varchar(50) NULL,
    country varchar(50) NOT NULL,
    CONSTRAINT UQ_GeoLocation UNIQUE (city, state, country)
);

CREATE TABLE oltp.Customers (
    user_id varchar(10) CONSTRAINT PK_Customers PRIMARY KEY,
    age int NOT NULL CONSTRAINT CK_Customers_Age CHECK (age BETWEEN 0 AND 120),
    gender char(1) NOT NULL CONSTRAINT CK_Customers_Gender CHECK (gender IN ('F','M')),
    occupation varchar(100) NULL,
    income_bracket varchar(20) NULL,
    registration_date date NOT NULL CONSTRAINT DF_Customers_Registration DEFAULT (CONVERT(date, SYSUTCDATETIME())),
    subscription_type varchar(50) NOT NULL CONSTRAINT CK_Customers_Plan CHECK (subscription_type IN ('Basic','Premium','Enterprise')),
    location_id int NULL CONSTRAINT FK_Customers_GeoLocation REFERENCES oltp.GeoLocation(location_id)
);

CREATE TABLE oltp.Products (
    product_key int IDENTITY(1,1) CONSTRAINT PK_Products PRIMARY KEY,
    product_id varchar(20) NOT NULL CONSTRAINT UQ_Products_ProductID UNIQUE,
    product_name varchar(100) NOT NULL,
    product_category varchar(50) NOT NULL
);

CREATE TABLE oltp.Coaches (
    coach_id varchar(10) CONSTRAINT PK_Coaches PRIMARY KEY,
    first_name varchar(50) NULL,
    last_name varchar(50) NULL,
    specialization varchar(50) NULL,
    experience_years int NULL CONSTRAINT CK_Coaches_Experience CHECK (experience_years >= 0),
    certification varchar(100) NULL,
    region varchar(50) NULL,
    contact_email varchar(100) NULL,
    contact_number varchar(20) NULL
);

CREATE TABLE oltp.Coach_Customer (
    id int IDENTITY(1,1) CONSTRAINT PK_Coach_Customer PRIMARY KEY,
    coach_id varchar(10) NOT NULL CONSTRAINT FK_Assignment_Coach REFERENCES oltp.Coaches(coach_id),
    user_id varchar(10) NOT NULL CONSTRAINT FK_Assignment_Customer REFERENCES oltp.Customers(user_id),
    start_date date NOT NULL,
    end_date date NULL,
    CONSTRAINT UQ_Assignment UNIQUE (coach_id, user_id, start_date),
    CONSTRAINT CK_Assignment_Dates CHECK (end_date >= start_date)
);

CREATE TABLE oltp.Devices (
    device_id varchar(10) CONSTRAINT PK_Devices PRIMARY KEY,
    user_id varchar(10) NOT NULL CONSTRAINT FK_Devices_Customers REFERENCES oltp.Customers(user_id),
    device_type varchar(100) NOT NULL,
    purchase_date date NOT NULL CONSTRAINT DF_Devices_Purchase DEFAULT (CONVERT(date, SYSUTCDATETIME())),
    last_sync_date date NOT NULL,
    firmware_version varchar(10) NOT NULL,
    battery_life_days decimal(3,1) NOT NULL,
    sync_frequency_daily int NOT NULL,
    active_hours_daily decimal(3,1) NOT NULL,
    total_steps_recorded bigint NOT NULL,
    total_workouts_recorded int NOT NULL,
    sleep_tracking_enabled bit NOT NULL CONSTRAINT DF_Devices_Sleep DEFAULT 0,
    heart_rate_monitoring_enabled bit NOT NULL CONSTRAINT DF_Devices_Heart DEFAULT 0,
    gps_enabled bit NOT NULL CONSTRAINT DF_Devices_Gps DEFAULT 0,
    notification_enabled bit NOT NULL CONSTRAINT DF_Devices_Notification DEFAULT 0,
    device_status varchar(50) NOT NULL,
    CONSTRAINT UQ_Devices_Owner UNIQUE (device_id, user_id),
    CONSTRAINT CK_Devices_Dates CHECK (last_sync_date >= purchase_date),
    CONSTRAINT CK_Devices_Status CHECK (device_status IN ('Active','Inactive','Retired')),
    CONSTRAINT CK_Devices_Usage CHECK (battery_life_days >= 0 AND sync_frequency_daily >= 0
        AND active_hours_daily BETWEEN 0 AND 24 AND total_steps_recorded >= 0 AND total_workouts_recorded >= 0)
);

CREATE TABLE oltp.HealthMetrics (
    record_id varchar(10) CONSTRAINT PK_HealthMetrics PRIMARY KEY,
    user_id varchar(10) NOT NULL CONSTRAINT FK_HealthMetrics_Customers REFERENCES oltp.Customers(user_id),
    month_date date NOT NULL,
    avg_heart_rate int NOT NULL,
    avg_resting_heart_rate int NOT NULL,
    avg_daily_steps int NOT NULL,
    avg_sleep_hours decimal(3,1) NOT NULL,
    avg_deep_sleep_hours decimal(3,1) NOT NULL,
    avg_daily_calories int NOT NULL,
    avg_exercise_minutes int NOT NULL,
    avg_stress_level decimal(3,1) NULL,
    avg_blood_oxygen decimal(4,1) NOT NULL,
    total_active_days int NOT NULL,
    workout_frequency int NOT NULL,
    achievement_rate decimal(3,2) NULL,
    CONSTRAINT UQ_HealthMetrics_CustomerMonth UNIQUE (user_id, month_date),
    CONSTRAINT CK_HealthMetrics_Month CHECK (DAY(month_date) = 1),
    CONSTRAINT CK_HealthMetrics_Values CHECK (avg_heart_rate BETWEEN 30 AND 200
        AND avg_resting_heart_rate BETWEEN 30 AND 100 AND avg_daily_steps >= 0 AND avg_sleep_hours BETWEEN 0 AND 24
        AND avg_deep_sleep_hours BETWEEN 0 AND 12 AND avg_deep_sleep_hours <= avg_sleep_hours
        AND avg_daily_calories >= 0 AND avg_exercise_minutes >= 0 AND avg_stress_level BETWEEN 0 AND 10
        AND avg_blood_oxygen BETWEEN 80 AND 100 AND total_active_days BETWEEN 0 AND DAY(EOMONTH(month_date))
        AND workout_frequency BETWEEN 0 AND 7 AND achievement_rate BETWEEN 0 AND 1)
);

CREATE TABLE oltp.HealthMetricsAudit (
    audit_id int IDENTITY(1,1) CONSTRAINT PK_HealthMetricsAudit PRIMARY KEY,
    record_id varchar(10) NOT NULL,
    user_id varchar(10) NOT NULL,
    old_value int NOT NULL,
    new_value int NOT NULL,
    updated_on datetime2(3) NOT NULL CONSTRAINT DF_HealthMetricsAudit_Time DEFAULT SYSUTCDATETIME()
);

CREATE TABLE oltp.Sales (
    sale_id varchar(10) CONSTRAINT PK_Sales PRIMARY KEY,
    user_id varchar(10) NOT NULL CONSTRAINT FK_Sales_Customer REFERENCES oltp.Customers(user_id),
    sale_date date NOT NULL CONSTRAINT DF_Sales_Date DEFAULT (CONVERT(date, SYSUTCDATETIME())),
    product_id varchar(20) NOT NULL CONSTRAINT FK_Sales_Product REFERENCES oltp.Products(product_id),
    unit_price decimal(10,2) NOT NULL,
    quantity int NOT NULL,
    discount_applied decimal(5,2) NULL,
    total_amount AS CONVERT(decimal(19,2), ROUND(unit_price * quantity *
        (1 - COALESCE(discount_applied, 0) / 100.00), 2)) PERSISTED,
    payment_method varchar(50) NOT NULL,
    subscription_plan varchar(50) NULL,
    sales_channel varchar(50) NOT NULL,
    region varchar(50) NOT NULL,
    sales_rep_id varchar(10) NOT NULL,
    CONSTRAINT CK_Sales_Values CHECK (quantity > 0 AND unit_price >= 0 AND discount_applied BETWEEN 0 AND 100),
    CONSTRAINT CK_Sales_Payment CHECK (payment_method IN ('Bank Transfer','PayPal','Credit Card')),
    CONSTRAINT CK_Sales_Channel CHECK (sales_channel IN ('Direct Sales','Retail','Online'))
);

CREATE TABLE oltp.Service_Tickets (
    ticket_id varchar(10) CONSTRAINT PK_Service_Tickets PRIMARY KEY,
    user_id varchar(10) NOT NULL CONSTRAINT FK_Tickets_Customers REFERENCES oltp.Customers(user_id),
    device_id varchar(10) NULL,
    issue_description varchar(255) NULL,
    ticket_status varchar(50) NOT NULL CONSTRAINT DF_Tickets_Status DEFAULT 'Open',
    creation_date date NOT NULL,
    resolution_date date NULL,
    CONSTRAINT FK_Tickets_DeviceOwner FOREIGN KEY (device_id, user_id) REFERENCES oltp.Devices(device_id, user_id),
    CONSTRAINT CK_Tickets_Status CHECK (ticket_status IN ('Open','In Progress','Resolved')),
    CONSTRAINT CK_Tickets_Resolution CHECK ((ticket_status = 'Resolved' AND resolution_date IS NOT NULL
        AND resolution_date >= creation_date) OR (ticket_status <> 'Resolved' AND resolution_date IS NULL))
);

CREATE INDEX IX_Customers_Location ON oltp.Customers(location_id);
CREATE INDEX IX_Assignment_User ON oltp.Coach_Customer(user_id, coach_id);
CREATE INDEX IX_Assignment_Active ON oltp.Coach_Customer(user_id) INCLUDE (end_date) WHERE end_date IS NULL;
CREATE INDEX IX_Devices_User ON oltp.Devices(user_id) INCLUDE (last_sync_date);
CREATE INDEX IX_Sales_User_Date ON oltp.Sales(user_id, sale_date);
CREATE INDEX IX_Sales_Product ON oltp.Sales(product_id);
CREATE INDEX IX_Tickets_User ON oltp.Service_Tickets(user_id, device_id);
CREATE INDEX IX_Tickets_Status ON oltp.Service_Tickets(ticket_status, creation_date);
