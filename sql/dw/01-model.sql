CREATE TABLE dw.DimDate (
    date_key int CONSTRAINT PK_DimDate PRIMARY KEY,
    calendar_date date NOT NULL CONSTRAINT UQ_DimDate UNIQUE,
    month_start AS DATEFROMPARTS(YEAR(calendar_date), MONTH(calendar_date), 1)
);
CREATE TABLE dw.DimCustomer (
    customer_key int IDENTITY CONSTRAINT PK_DimCustomer PRIMARY KEY,
    user_id varchar(10) NOT NULL CONSTRAINT UQ_DimCustomer UNIQUE,
    age int NOT NULL, gender char(1) NOT NULL, occupation varchar(100) NULL,
    income_bracket varchar(20) NULL, subscription_type varchar(50) NOT NULL, registration_date date NOT NULL
);
CREATE TABLE dw.DimProduct (
    product_key int IDENTITY CONSTRAINT PK_DimProduct PRIMARY KEY,
    product_id varchar(20) NOT NULL CONSTRAINT UQ_DimProduct UNIQUE,
    product_name varchar(100) NOT NULL, product_category varchar(50) NOT NULL
);
CREATE TABLE dw.DimCoach (
    coach_key int IDENTITY CONSTRAINT PK_DimCoach PRIMARY KEY,
    coach_id varchar(10) NOT NULL CONSTRAINT UQ_DimCoach UNIQUE,
    first_name varchar(50) NULL, last_name varchar(50) NULL, specialization varchar(50) NULL,
    experience_years int NULL, certification varchar(100) NULL, region varchar(50) NULL
);
CREATE TABLE dw.DimDevice (
    device_key int IDENTITY CONSTRAINT PK_DimDevice PRIMARY KEY,
    device_id varchar(10) NOT NULL CONSTRAINT UQ_DimDevice UNIQUE,
    device_type varchar(100) NOT NULL, firmware_version varchar(10) NOT NULL,
    battery_life_days decimal(3,1) NOT NULL, sleep_tracking_enabled bit NOT NULL,
    heart_rate_monitoring_enabled bit NOT NULL, gps_enabled bit NOT NULL, notification_enabled bit NOT NULL
);
CREATE TABLE dw.DimLocation (
    location_key int IDENTITY CONSTRAINT PK_DimLocation PRIMARY KEY,
    location_id int NOT NULL CONSTRAINT UQ_DimLocation UNIQUE,
    city varchar(100) NOT NULL, state varchar(50) NULL, country varchar(50) NOT NULL
);

CREATE TABLE dw.FactSales (
    sale_id varchar(10) CONSTRAINT PK_FactSales PRIMARY KEY,
    customer_key int NOT NULL CONSTRAINT FK_FactSales_Customer REFERENCES dw.DimCustomer(customer_key),
    product_key int NOT NULL CONSTRAINT FK_FactSales_Product REFERENCES dw.DimProduct(product_key),
    sale_date_key int NOT NULL CONSTRAINT FK_FactSales_Date REFERENCES dw.DimDate(date_key),
    customer_location_key int NULL CONSTRAINT FK_FactSales_Location REFERENCES dw.DimLocation(location_key),
    unit_price decimal(10,2) NOT NULL, quantity int NOT NULL, discount_applied decimal(5,2) NULL,
    total_amount decimal(19,2) NOT NULL, payment_method varchar(50) NOT NULL,
    subscription_plan varchar(50) NULL, sales_channel varchar(50) NOT NULL, region varchar(50) NOT NULL,
    sales_rep_id varchar(10) NOT NULL
);
CREATE INDEX IX_FactSales_Date ON dw.FactSales(sale_date_key) INCLUDE (quantity,total_amount);

CREATE TABLE dw.FactHealthMetrics (
    record_id varchar(10) CONSTRAINT PK_FactHealthMetrics PRIMARY KEY,
    customer_key int NOT NULL CONSTRAINT FK_FactHealthMetrics_Customer REFERENCES dw.DimCustomer(customer_key),
    month_date_key int NOT NULL CONSTRAINT FK_FactHealthMetrics_Month REFERENCES dw.DimDate(date_key),
    avg_heart_rate int NOT NULL, avg_resting_heart_rate int NOT NULL, avg_daily_steps int NOT NULL,
    avg_sleep_hours decimal(3,1) NOT NULL, avg_deep_sleep_hours decimal(3,1) NOT NULL,
    avg_daily_calories int NOT NULL, avg_exercise_minutes int NOT NULL, avg_stress_level decimal(3,1) NULL,
    avg_blood_oxygen decimal(4,1) NOT NULL, total_active_days int NOT NULL,
    workout_frequency int NOT NULL, achievement_rate decimal(3,2) NULL,
    CONSTRAINT UQ_FactHealthMetrics_CustomerMonth UNIQUE (customer_key, month_date_key)
);

CREATE TABLE dw.FactDevices (
    device_key int CONSTRAINT PK_FactDevices PRIMARY KEY
        CONSTRAINT FK_FactDevices_Device REFERENCES dw.DimDevice(device_key),
    customer_key int NOT NULL CONSTRAINT FK_FactDevices_Customer REFERENCES dw.DimCustomer(customer_key),
    purchase_date_key int NOT NULL CONSTRAINT FK_FactDevices_Purchase REFERENCES dw.DimDate(date_key),
    last_sync_date_key int NOT NULL CONSTRAINT FK_FactDevices_Sync REFERENCES dw.DimDate(date_key),
    sync_frequency_daily int NOT NULL, active_hours_daily decimal(3,1) NOT NULL,
    total_steps_recorded bigint NOT NULL, total_workouts_recorded int NOT NULL, device_status varchar(50) NOT NULL
);

CREATE TABLE dw.FactServiceTickets (
    ticket_id varchar(10) CONSTRAINT PK_FactServiceTickets PRIMARY KEY,
    customer_key int NOT NULL CONSTRAINT FK_FactTickets_Customer REFERENCES dw.DimCustomer(customer_key),
    device_key int NULL CONSTRAINT FK_FactTickets_Device REFERENCES dw.DimDevice(device_key),
    creation_date_key int NOT NULL CONSTRAINT FK_FactTickets_Creation REFERENCES dw.DimDate(date_key),
    resolution_date_key int NULL CONSTRAINT FK_FactTickets_Resolution REFERENCES dw.DimDate(date_key),
    ticket_status varchar(50) NOT NULL, resolution_days int NULL
);

CREATE TABLE dw.FactCoachAssignment (
    assignment_id int CONSTRAINT PK_FactCoachAssignment PRIMARY KEY,
    customer_key int NOT NULL CONSTRAINT FK_FactAssignment_Customer REFERENCES dw.DimCustomer(customer_key),
    coach_key int NOT NULL CONSTRAINT FK_FactAssignment_Coach REFERENCES dw.DimCoach(coach_key),
    start_date_key int NOT NULL CONSTRAINT FK_FactAssignment_Start REFERENCES dw.DimDate(date_key),
    end_date_key int NULL CONSTRAINT FK_FactAssignment_End REFERENCES dw.DimDate(date_key)
);
