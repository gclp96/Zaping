-- INV-V2-04: Physical Position Foundation.
-- Expand only: no stock assignment, backfill or operational activation.

BEGIN;

-- 1. Add nullable physical dimensions.

ALTER TABLE "InventoryPosition"
    ADD COLUMN "warehouseId" TEXT,
    ADD COLUMN "storageLocationId" TEXT;

-- 2. Composite identity for warehouse-scoped locations.

CREATE UNIQUE INDEX "StorageLocation_id_companyId_warehouseId_key"
    ON "StorageLocation" ("id", "companyId", "warehouseId");

-- 3. Tenant-aware foreign keys.

ALTER TABLE "InventoryPosition"
    ADD CONSTRAINT "InventoryPosition_warehouseId_companyId_fkey"
    FOREIGN KEY ("warehouseId", "companyId")
    REFERENCES "Warehouse" ("id", "companyId")
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

ALTER TABLE "InventoryPosition"
    ADD CONSTRAINT "InventoryPosition_storageLocationId_companyId_warehouseId_fkey"
    FOREIGN KEY ("storageLocationId", "companyId", "warehouseId")
    REFERENCES "StorageLocation" ("id", "companyId", "warehouseId")
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

-- 4. Permanent location integrity constraints.

ALTER TABLE "InventoryPosition"
    ADD CONSTRAINT "InventoryPosition_location_requires_warehouse_check"
    CHECK (
        "storageLocationId" IS NULL
        OR "warehouseId" IS NOT NULL
    );

ALTER TABLE "InventoryPosition"
    ADD CONSTRAINT "InventoryPosition_custody_location_check"
    CHECK (
        state <> 'CUSTODY'
        OR (
            "warehouseId" IS NULL
            AND "storageLocationId" IS NULL
        )
    );

-- 5. Extend AVAILABLE position identity.
-- Preserve legacy NULL identities and unbatched expiration semantics.

DROP INDEX "position_available_batch_uq";

CREATE UNIQUE INDEX "position_available_batch_uq"
    ON "InventoryPosition" (
        "companyId",
        "productId",
        "inventoryBatchId",
        "warehouseId",
        "storageLocationId"
    )
    NULLS NOT DISTINCT
    WHERE state = 'AVAILABLE'
        AND "inventoryBatchId" IS NOT NULL;

DROP INDEX "position_available_unbatched_expiry_uq";

CREATE UNIQUE INDEX "position_available_unbatched_expiry_uq"
    ON "InventoryPosition" (
        "companyId",
        "productId",
        "expirationDate",
        "warehouseId",
        "storageLocationId"
    )
    NULLS NOT DISTINCT
    WHERE state = 'AVAILABLE'
        AND "inventoryBatchId" IS NULL;

-- Existing CUSTODY indexes remain unchanged.

-- 6. Prevent direct mutation of location identity.
-- Future relocations must produce physical evidence.

CREATE FUNCTION public.inventory_position_location_identity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    RAISE EXCEPTION 'Physical position location identity is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'InventoryPosition_location_identity_guard';

    RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryPosition_location_identity_guard"
    AFTER UPDATE ON "InventoryPosition"
    FOR EACH ROW
    WHEN (
        OLD."warehouseId" IS DISTINCT FROM NEW."warehouseId"
        OR OLD."storageLocationId" IS DISTINCT FROM NEW."storageLocationId"
    )
    EXECUTE FUNCTION public.inventory_position_location_identity_guard();

-- 7. Temporary fail-closed activation barrier.
-- Removal requires a separately approved inventory evolution.

ALTER TABLE "InventoryPosition"
    ADD CONSTRAINT "InventoryPosition_location_activation_check"
    CHECK (
        "warehouseId" IS NULL
        AND "storageLocationId" IS NULL
    );

COMMIT;