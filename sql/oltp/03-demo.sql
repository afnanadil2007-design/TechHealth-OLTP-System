-- Fixed, fictional fixture. Only the guarded seed command runs this file.
INSERT oltp.GeoLocation (city,state,country) VALUES
    ('Aster Bay','Northbank','Exampleland'), ('Juniper Port',NULL,'Exampleland');
DECLARE @aster int = (SELECT location_id FROM oltp.GeoLocation WHERE city='Aster Bay' AND country='Exampleland');
DECLARE @juniper int = (SELECT location_id FROM oltp.GeoLocation WHERE city='Juniper Port' AND country='Exampleland');
INSERT oltp.Customers (user_id,age,gender,occupation,income_bracket,registration_date,subscription_type,location_id) VALUES
    ('U001',31,'F','Illustrator','Middle','20250101','Basic',@aster),
    ('U002',45,'M',NULL,NULL,'20250102','Premium',@juniper),
    ('U003',28,'F','Technician','Middle','20250210','Enterprise',NULL);
INSERT oltp.Products (product_id,product_name,product_category) VALUES
    ('P-BAND','Aster Activity Band','Device'), ('P-STRAP','Juniper Strap','Accessory'),
    ('P-PLAN','Activity Plus','Subscription');
INSERT oltp.Coaches (coach_id,first_name,last_name,specialization,experience_years,certification,region,contact_email) VALUES
    ('C001','Demo','Aster','Activity',4,'Example accreditation','North','aster@example.invalid'),
    ('C002','Demo','Juniper','Recovery',2,NULL,'South',NULL);
INSERT oltp.Coach_Customer (coach_id,user_id,start_date,end_date) VALUES
    ('C001','U001','20250105','20250131'), ('C001','U001','20250201',NULL), ('C002','U002','20250121',NULL);
INSERT oltp.Devices (device_id,user_id,device_type,purchase_date,last_sync_date,firmware_version,
    battery_life_days,sync_frequency_daily,active_hours_daily,total_steps_recorded,total_workouts_recorded,
    sleep_tracking_enabled,heart_rate_monitoring_enabled,gps_enabled,notification_enabled,device_status) VALUES
    ('D001','U001','Band','20250105','20250331','1.1',5.0,2,8.0,100000,20,1,1,0,1,'Active'),
    ('D002','U002','Watch','20250121','20250319','2.2',3.0,1,6.0,40000,8,1,1,1,0,'Active'),
    ('D003','U001','Band','20250201','20250201','1.0',0.0,0,0.0,0,0,0,0,0,0,'Retired');
INSERT oltp.HealthMetrics (record_id,user_id,month_date,avg_heart_rate,avg_resting_heart_rate,avg_daily_steps,
    avg_sleep_hours,avg_deep_sleep_hours,avg_daily_calories,avg_exercise_minutes,avg_stress_level,
    avg_blood_oxygen,total_active_days,workout_frequency,achievement_rate) VALUES
    ('H001','U001','20250101',75,61,6000,7.0,2.0,2100,30,4.0,97.0,15,3,.60),
    ('H002','U001','20250201',72,59,10000,8.0,2.5,2200,60,3.0,98.0,22,5,1.00),
    ('H003','U002','20250101',80,65,4000,6.5,1.5,1900,15,NULL,96.0,8,2,.25),
    ('H004','U002','20250301',79,63,5000,7.0,1.8,1980,20,6.0,97.0,10,2,NULL);
INSERT oltp.Sales (sale_id,user_id,sale_date,product_id,unit_price,quantity,discount_applied,payment_method,
    subscription_plan,sales_channel,region,sales_rep_id) VALUES
    ('S001','U001','20250105','P-BAND',100.00,1,NULL,'Credit Card','Basic','Online','North','R001'),
    ('S002','U001','20250105','P-STRAP',20.00,2,10.00,'Credit Card','Basic','Online','North','R001'),
    ('S003','U002','20250131','P-BAND',100.00,1,5.00,'PayPal','Premium','Retail','South','R002'),
    ('S004','U003','20250201','P-PLAN',15.00,3,0.00,'Bank Transfer','Enterprise','Direct Sales','North','R001'),
    ('S005','U002','20250310','P-STRAP',20.00,1,100.00,'PayPal',NULL,'Online','South','R002'),
    ('S006','U001','20250331','P-STRAP',9.99,1,12.50,'Credit Card',NULL,'Online','North','R001');
INSERT oltp.Service_Tickets (ticket_id,user_id,device_id,issue_description,ticket_status,creation_date,resolution_date) VALUES
    ('T001','U001','D001','Demo pairing issue','Resolved','20250106','20250108'),
    ('T002','U002','D002','Demo firmware question','Open','20250201',NULL),
    ('T003','U001',NULL,'Demo subscription question','In Progress','20250302',NULL);
