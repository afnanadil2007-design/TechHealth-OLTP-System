-- Run in the TechHealth database using the writer identity.
-- A single transaction shows the insert and then discards it.
BEGIN TRY
    BEGIN TRANSACTION;
    INSERT oltp.GeoLocation (city,state,country) VALUES ('Practice Ridge',NULL,'Exampleland');
    SELECT location_id FROM oltp.GeoLocation WHERE location_id=CONVERT(int,SCOPE_IDENTITY());
    ROLLBACK;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK;
    THROW;
END CATCH;
GO
-- The batch is in autocommit mode after the rollback.
EXEC etl.RefreshWarehouse;
