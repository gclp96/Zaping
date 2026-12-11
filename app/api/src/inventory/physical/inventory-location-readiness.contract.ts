import type { InventoryAuthority } from './inventory-authority-resolver';

export type InventoryLocationReadinessStatus = 'READY' | 'REVIEW' | 'BLOCKED';

export type InventoryLocationReadinessSeverity = 'REVIEW' | 'BLOCKING';

export type InventoryLocationReadinessCode =
  | 'LEGACY_AUTHORITY'
  | 'CUTOVER_IN_PROGRESS'
  | 'PRODUCT_STOCK_MISMATCH'
  | 'BATCH_QUANTITY_MISMATCH'
  | 'UNASSIGNED_AVAILABLE_POSITION'
  | 'UNEXPECTED_LOCALIZED_POSITION'
  | 'NO_WAREHOUSE_CONFIGURED'
  | 'UNSUPPORTED_POSITION_TRACKING'
  | 'PHYSICAL_QUANTITY_LIMIT';

export type InventoryLocationReadinessFinding = {
  readonly code: InventoryLocationReadinessCode;
  readonly severity: InventoryLocationReadinessSeverity;
  readonly productId?: string;
  readonly batchId?: string;
  readonly positionId?: string;
  readonly expected?: string;
  readonly observed?: string;
};

export type InventoryLocationReadinessProduct = {
  readonly productId: string;
  readonly isActive: boolean;
  readonly projectedStock: number;
  readonly physicalOwned: string;
  readonly availableStateQuantity: string;
  readonly custodyQuantity: string;
};

export type InventoryLocationReadinessBatch = {
  readonly batchId: string;
  readonly productId: string;
  readonly lotNumber: string;
  readonly isActive: boolean;
  readonly expirationDate: string | null;
  readonly projectedAvailable: number;
  readonly physicalAvailable: string;
};

export type InventoryLocationReadinessPosition = {
  readonly positionId: string;
  readonly productId: string;
  readonly inventoryBatchId: string | null;
  readonly warehouseId: string | null;
  readonly storageLocationId: string | null;
  readonly expirationDate: string | null;
  readonly state: 'AVAILABLE' | 'CUSTODY';
  readonly contextType: string | null;
  readonly contextId: string | null;
  readonly quantity: number;
  readonly revision: number;
};

export type InventoryLocationReadinessWarehouse = {
  readonly warehouseId: string;
  readonly branchId: string;
  readonly storageLocationIds: readonly string[];
};

export type InventoryLocationReadinessSnapshot = {
  readonly products: readonly InventoryLocationReadinessProduct[];
  readonly batches: readonly InventoryLocationReadinessBatch[];
  readonly positions: readonly InventoryLocationReadinessPosition[];
  readonly warehouses: readonly InventoryLocationReadinessWarehouse[];
};

type InventoryLocationReadinessReportBase = {
  readonly formatVersion: 1;
  readonly companyId: string;
  readonly observedAt: string;
  readonly findings: readonly InventoryLocationReadinessFinding[];
  readonly activationAuthorized: false;
};

export type InventoryLocationReadinessReport =
  InventoryLocationReadinessReportBase &
    (
      | {
          readonly authority: Exclude<InventoryAuthority, 'PHYSICAL'>;
          readonly status: 'BLOCKED';
          readonly snapshot: null;
        }
      | {
          readonly authority: 'PHYSICAL';
          readonly status: InventoryLocationReadinessStatus;
          readonly snapshot: InventoryLocationReadinessSnapshot;
        }
    );
