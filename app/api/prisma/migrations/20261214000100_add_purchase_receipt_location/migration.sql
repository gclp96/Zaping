-- INV-V2-08: Location-Aware Purchase Receipts.
-- Additive migration. No backfill or operational activation.

BEGIN;

ALTER TABLE "PurchaseReceipt"
    ADD COLUMN "warehouseId" TEXT,
    ADD COLUMN "storageLocationId" TEXT;

-- Tenant-aware warehouse reference.

ALTER TABLE "PurchaseReceipt"
    ADD CONSTRAINT "PurchaseReceipt_warehouseId_companyId_fkey"
    FOREIGN KEY ("warehouseId", "companyId")
    REFERENCES "Warehouse" ("id", "companyId")
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

-- Storage location must belong to the same warehouse and company.

ALTER TABLE "PurchaseReceipt"
    ADD CONSTRAINT "PurchaseReceipt_storageLocationId_companyId_warehouseId_fkey"
    FOREIGN KEY (
        "storageLocationId",
        "companyId",
        "warehouseId"
    )
    REFERENCES "StorageLocation" (
        "id",
        "companyId",
        "warehouseId"
    )
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

ALTER TABLE "PurchaseReceipt"
    ADD CONSTRAINT "PurchaseReceipt_location_requires_warehouse_check"
    CHECK (
        "storageLocationId" IS NULL
        OR "warehouseId" IS NOT NULL
    );

-- Preserve the original destination of a committed receipt.

CREATE FUNCTION public.purchase_receipt_location_identity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    RAISE EXCEPTION 'Purchase receipt location identity is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'PurchaseReceipt_location_identity_guard';

    RETURN NEW;
END;
$$;

CREATE TRIGGER "PurchaseReceipt_location_identity_guard"
    AFTER UPDATE ON "PurchaseReceipt"
    FOR EACH ROW
    WHEN (
        OLD."warehouseId" IS DISTINCT FROM NEW."warehouseId"
        OR OLD."storageLocationId" IS DISTINCT FROM NEW."storageLocationId"
    )
    EXECUTE FUNCTION public.purchase_receipt_location_identity_guard();

COMMIT;
