-- Organization foundation only: no inventory positions or historical effects are changed.
CREATE TABLE "Branch" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Warehouse" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StorageLocation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StorageLocation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Branch_id_companyId_key" ON "Branch"("id", "companyId");
CREATE UNIQUE INDEX "Branch_companyId_code_key" ON "Branch"("companyId", "code");
CREATE UNIQUE INDEX "Warehouse_id_companyId_key" ON "Warehouse"("id", "companyId");
CREATE UNIQUE INDEX "Warehouse_companyId_branchId_code_key" ON "Warehouse"("companyId", "branchId", "code");
CREATE UNIQUE INDEX "StorageLocation_id_companyId_key" ON "StorageLocation"("id", "companyId");
CREATE UNIQUE INDEX "StorageLocation_companyId_warehouseId_code_key" ON "StorageLocation"("companyId", "warehouseId", "code");

ALTER TABLE "Branch" ADD CONSTRAINT "Branch_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_branchId_companyId_fkey"
    FOREIGN KEY ("branchId", "companyId") REFERENCES "Branch"("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_warehouseId_companyId_fkey"
    FOREIGN KEY ("warehouseId", "companyId") REFERENCES "Warehouse"("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Create administrative defaults; this is not a physical stock assignment.
INSERT INTO "Branch" ("id", "companyId", "code", "name", "updatedAt")
SELECT gen_random_uuid()::text, "id", 'PRINCIPAL', 'Sucursal principal', CURRENT_TIMESTAMP
FROM "Company";

INSERT INTO "Warehouse" ("id", "companyId", "branchId", "code", "name", "updatedAt")
SELECT gen_random_uuid()::text, "companyId", "id", 'GENERAL', 'Almacén general', CURRENT_TIMESTAMP
FROM "Branch";
