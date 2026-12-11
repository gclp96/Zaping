import { Prisma, PrismaClient } from '@prisma/client';
import { InventoryAuthorityResolver } from './inventory-authority-resolver';
import { MAX_PHYSICAL_QUANTITY } from './physical-inventory.contract';
import type {
  InventoryLocationReadinessFinding,
  InventoryLocationReadinessReport,
} from './inventory-location-readiness.contract';

type PhysicalTotals = {
  owned: bigint;
  available: bigint;
  custody: bigint;
};

function emptyTotals(): PhysicalTotals {
  return {
    owned: 0n,
    available: 0n,
    custody: 0n,
  };
}

function exceedsQuantityLimit(quantity: bigint): boolean {
  return quantity < 0n || quantity > BigInt(MAX_PHYSICAL_QUANTITY);
}

export class InventoryLocationReadinessService {
  constructor(
    private readonly authorityResolver = new InventoryAuthorityResolver(),
  ) {}

  async diagnose(
    db: PrismaClient,
    companyId: string,
  ): Promise<InventoryLocationReadinessReport> {
    const source = await this.readSnapshot(db, companyId);

    const findings: InventoryLocationReadinessFinding[] = [];

    const reportBase = {
      formatVersion: 1,
      companyId,
      observedAt: source.observedAt,
      activationAuthorized: false,
    } as const;

    if (source.authority !== 'PHYSICAL') {
      findings.push({
        code:
          source.authority === 'LEGACY'
            ? 'LEGACY_AUTHORITY'
            : 'CUTOVER_IN_PROGRESS',
        severity: 'BLOCKING',
      });

      return {
        ...reportBase,
        authority: source.authority,
        status: 'BLOCKED',
        findings,
        snapshot: null,
      };
    }

    const { products, batches, positions, warehouses } = source.snapshot;

    const productsById = new Map(
      products.map((product) => [product.id, product] as const),
    );

    const batchesById = new Map(
      batches.map((batch) => [batch.id, batch] as const),
    );

    const productTotals = new Map<string, PhysicalTotals>();
    const batchTotals = new Map<string, bigint>();

    // Fail closed if source integrity cannot be established.
    for (const product of products) {
      if (product.companyId !== companyId) {
        throw new Error('LOCATION_READINESS_SOURCE_INTEGRITY');
      }
    }

    for (const batch of batches) {
      if (batch.companyId !== companyId || !productsById.has(batch.productId)) {
        throw new Error('LOCATION_READINESS_SOURCE_INTEGRITY');
      }
    }

    for (const warehouse of warehouses) {
      if (
        warehouse.companyId !== companyId ||
        warehouse.locations.some(
          (location) =>
            location.companyId !== companyId ||
            location.warehouseId !== warehouse.id,
        )
      ) {
        throw new Error('LOCATION_READINESS_SOURCE_INTEGRITY');
      }
    }

    for (const position of positions) {
      const product = productsById.get(position.productId);

      const batch =
        position.inventoryBatchId === null
          ? null
          : batchesById.get(position.inventoryBatchId);

      if (
        position.companyId !== companyId ||
        !product ||
        (position.inventoryBatchId !== null &&
          (!batch || batch.productId !== position.productId))
      ) {
        throw new Error('LOCATION_READINESS_SOURCE_INTEGRITY');
      }

      const quantity = BigInt(position.quantity);

      if (exceedsQuantityLimit(quantity)) {
        findings.push({
          code: 'PHYSICAL_QUANTITY_LIMIT',
          severity: 'BLOCKING',
          productId: position.productId,
          positionId: position.id,
          observed: quantity.toString(),
        });
      }

      const isLocalized =
        position.warehouseId !== null || position.storageLocationId !== null;

      if (isLocalized) {
        findings.push({
          code: 'UNEXPECTED_LOCALIZED_POSITION',
          severity: 'BLOCKING',
          productId: position.productId,
          positionId: position.id,
        });
      }

      if (product.inventoryTracking !== 'QUANTITY') {
        findings.push({
          code: 'UNSUPPORTED_POSITION_TRACKING',
          severity: 'BLOCKING',
          productId: position.productId,
          positionId: position.id,
          expected: 'QUANTITY',
          observed: product.inventoryTracking,
        });

        continue;
      }

      const totals = productTotals.get(position.productId) ?? emptyTotals();

      totals.owned += quantity;

      if (position.state === 'AVAILABLE') {
        totals.available += quantity;

        if (position.inventoryBatchId !== null) {
          const previous = batchTotals.get(position.inventoryBatchId) ?? 0n;

          batchTotals.set(position.inventoryBatchId, previous + quantity);
        }

        if (!isLocalized && quantity > 0n) {
          findings.push({
            code: 'UNASSIGNED_AVAILABLE_POSITION',
            severity: 'REVIEW',
            productId: position.productId,
            positionId: position.id,
            observed: quantity.toString(),
          });
        }
      } else {
        totals.custody += quantity;
      }

      productTotals.set(position.productId, totals);
    }

    const productReports = products
      .filter((product) => product.inventoryTracking === 'QUANTITY')
      .map((product) => {
        const totals = productTotals.get(product.id) ?? emptyTotals();

        const projected = BigInt(product.stock);

        if (
          [projected, totals.owned, totals.available, totals.custody].some(
            exceedsQuantityLimit,
          )
        ) {
          findings.push({
            code: 'PHYSICAL_QUANTITY_LIMIT',
            severity: 'BLOCKING',
            productId: product.id,
          });
        }

        if (projected !== totals.owned) {
          findings.push({
            code: 'PRODUCT_STOCK_MISMATCH',
            severity: 'BLOCKING',
            productId: product.id,
            expected: projected.toString(),
            observed: totals.owned.toString(),
          });
        }

        return {
          productId: product.id,
          isActive: product.isActive,
          projectedStock: product.stock,
          physicalOwned: totals.owned.toString(),
          availableStateQuantity: totals.available.toString(),
          custodyQuantity: totals.custody.toString(),
        };
      });

    const batchReports = batches
      .filter(
        (batch) =>
          productsById.get(batch.productId)?.inventoryTracking === 'QUANTITY',
      )
      .map((batch) => {
        const physical = batchTotals.get(batch.id) ?? 0n;
        const projected = BigInt(batch.availableQuantity);

        if (exceedsQuantityLimit(physical) || exceedsQuantityLimit(projected)) {
          findings.push({
            code: 'PHYSICAL_QUANTITY_LIMIT',
            severity: 'BLOCKING',
            productId: batch.productId,
            batchId: batch.id,
          });
        }

        if (projected !== physical) {
          findings.push({
            code: 'BATCH_QUANTITY_MISMATCH',
            severity: 'BLOCKING',
            productId: batch.productId,
            batchId: batch.id,
            expected: projected.toString(),
            observed: physical.toString(),
          });
        }

        return {
          batchId: batch.id,
          productId: batch.productId,
          lotNumber: batch.lotNumber,
          isActive: batch.isActive,
          expirationDate:
            batch.expirationDate?.toISOString().slice(0, 10) ?? null,
          projectedAvailable: batch.availableQuantity,
          physicalAvailable: physical.toString(),
        };
      });

    if (warehouses.length === 0) {
      findings.push({
        code: 'NO_WAREHOUSE_CONFIGURED',
        severity: 'BLOCKING',
      });
    }

    const status = findings.some((finding) => finding.severity === 'BLOCKING')
      ? 'BLOCKED'
      : findings.some((finding) => finding.severity === 'REVIEW')
        ? 'REVIEW'
        : 'READY';

    return {
      ...reportBase,
      authority: 'PHYSICAL',
      status,
      findings,
      snapshot: {
        products: productReports,
        batches: batchReports,
        positions: positions.map((position) => ({
          positionId: position.id,
          productId: position.productId,
          inventoryBatchId: position.inventoryBatchId,
          warehouseId: position.warehouseId,
          storageLocationId: position.storageLocationId,
          expirationDate:
            position.expirationDate?.toISOString().slice(0, 10) ?? null,
          state: position.state,
          contextType: position.contextType,
          contextId: position.contextId,
          quantity: position.quantity,
          revision: position.revision,
        })),
        warehouses: warehouses.map((warehouse) => ({
          warehouseId: warehouse.id,
          branchId: warehouse.branchId,
          storageLocationIds: warehouse.locations.map(
            (location) => location.id,
          ),
        })),
      },
    };
  }

  async readSnapshot(db: PrismaClient, companyId: string) {
    return db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;

        const authority = await this.authorityResolver.resolve(tx, companyId);

        const [clock] = await tx.$queryRaw<{ observedAt: Date }[]>`
          SELECT transaction_timestamp() AS "observedAt"
        `;

        const observedAt = clock.observedAt.toISOString();

        if (authority !== 'PHYSICAL') {
          return {
            authority,
            companyId,
            observedAt,
            snapshot: null,
          } as const;
        }

        const snapshot = await this.readPhysicalSources(tx, companyId);

        return {
          authority,
          companyId,
          observedAt,
          snapshot,
        } as const;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5000,
        timeout: 60000,
      },
    );
  }

  private async readPhysicalSources(
    tx: Prisma.TransactionClient,
    companyId: string,
  ) {
    const products = await tx.product.findMany({
      where: { companyId },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        companyId: true,
        inventoryTracking: true,
        lotTracking: true,
        isActive: true,
        stock: true,
      },
    });

    const batches = await tx.inventoryBatch.findMany({
      where: { companyId },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        companyId: true,
        productId: true,
        lotNumber: true,
        expirationDate: true,
        initialQuantity: true,
        availableQuantity: true,
        isActive: true,
      },
    });

    const positions = await tx.inventoryPosition.findMany({
      where: { companyId },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        companyId: true,
        productId: true,
        inventoryBatchId: true,
        warehouseId: true,
        storageLocationId: true,
        expirationDate: true,
        state: true,
        contextType: true,
        contextId: true,
        quantity: true,
        revision: true,
      },
    });

    const warehouses = await tx.warehouse.findMany({
      where: { companyId },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        companyId: true,
        branchId: true,
        locations: {
          where: { companyId },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            companyId: true,
            warehouseId: true,
          },
        },
      },
    });

    return {
      products,
      batches,
      positions,
      warehouses,
    };
  }
}
