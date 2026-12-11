import type { Prisma, PrismaClient } from '@prisma/client';
import { InventoryAuthorityResolver } from './inventory-authority-resolver';
import { InventoryLocationReadinessService } from './inventory-location-readiness.service';
import { MAX_PHYSICAL_QUANTITY } from './physical-inventory.contract';

const COMPANY_ID = '10000000-0000-4000-8000-000000000001';
const OTHER_COMPANY_ID = '10000000-0000-4000-8000-000000000002';
const PRODUCT_ID = '20000000-0000-4000-8000-000000000001';
const BATCH_ID = '30000000-0000-4000-8000-000000000001';
const POSITION_ID = '40000000-0000-4000-8000-000000000001';
const CUSTODY_ID = '40000000-0000-4000-8000-000000000002';
const BRANCH_ID = '50000000-0000-4000-8000-000000000001';
const WAREHOUSE_ID = '60000000-0000-4000-8000-000000000001';
const LOCATION_ID = '70000000-0000-4000-8000-000000000001';

const OBSERVED_AT = '2026-12-10T20:00:00.000Z';

type ReadResult = Awaited<
  ReturnType<InventoryLocationReadinessService['readSnapshot']>
>;

type PhysicalSource = Extract<ReadResult, { authority: 'PHYSICAL' }>;

function createSource(): PhysicalSource {
  return {
    authority: 'PHYSICAL',
    companyId: COMPANY_ID,
    observedAt: OBSERVED_AT,
    snapshot: {
      products: [
        {
          id: PRODUCT_ID,
          companyId: COMPANY_ID,
          inventoryTracking: 'QUANTITY',
          lotTracking: 'OPTIONAL',
          isActive: true,
          stock: 100,
        },
      ],
      batches: [
        {
          id: BATCH_ID,
          companyId: COMPANY_ID,
          productId: PRODUCT_ID,
          lotNumber: 'LOT-001',
          expirationDate: new Date('2027-12-31T00:00:00.000Z'),
          initialQuantity: 100,
          availableQuantity: 80,
          isActive: true,
        },
      ],
      positions: [
        {
          id: POSITION_ID,
          companyId: COMPANY_ID,
          productId: PRODUCT_ID,
          inventoryBatchId: BATCH_ID,
          warehouseId: null,
          storageLocationId: null,
          expirationDate: null,
          state: 'AVAILABLE',
          contextType: null,
          contextId: null,
          quantity: 80,
          revision: 1,
        },
        {
          id: CUSTODY_ID,
          companyId: COMPANY_ID,
          productId: PRODUCT_ID,
          inventoryBatchId: BATCH_ID,
          warehouseId: null,
          storageLocationId: null,
          expirationDate: null,
          state: 'CUSTODY',
          contextType: 'HEALTHCARE_CASE',
          contextId: 'case-001',
          quantity: 20,
          revision: 2,
        },
      ],
      warehouses: [
        {
          id: WAREHOUSE_ID,
          companyId: COMPANY_ID,
          branchId: BRANCH_ID,
          locations: [
            {
              id: LOCATION_ID,
              companyId: COMPANY_ID,
              warehouseId: WAREHOUSE_ID,
            },
          ],
        },
      ],
    },
  };
}

describe('InventoryLocationReadinessService', () => {
  let service: InventoryLocationReadinessService;

  const db = {} as PrismaClient;

  beforeEach(() => {
    service = new InventoryLocationReadinessService();
  });

  async function diagnose(source = createSource()) {
    jest.spyOn(service, 'readSnapshot').mockResolvedValue(source);

    return service.diagnose(db, COMPANY_ID);
  }

  describe('inventory authority', () => {
    it.each(['LEGACY', 'CUTOVER'] as const)(
      'blocks %s without evaluating physical stock',
      async (authority) => {
        jest.spyOn(service, 'readSnapshot').mockResolvedValue({
          authority,
          companyId: COMPANY_ID,
          observedAt: OBSERVED_AT,
          snapshot: null,
        });

        const report = await service.diagnose(db, COMPANY_ID);

        expect(report.status).toBe('BLOCKED');
        expect(report.authority).toBe(authority);
        expect(report.snapshot).toBeNull();
        expect(report.activationAuthorized).toBe(false);

        expect(report.findings).toEqual([
          {
            code:
              authority === 'LEGACY'
                ? 'LEGACY_AUTHORITY'
                : 'CUTOVER_IN_PROGRESS',
            severity: 'BLOCKING',
          },
        ]);
      },
    );
  });

  describe('product and batch reconciliation', () => {
    it('reconciles owned stock including custody', async () => {
      const report = await diagnose();

      expect(report.status).toBe('REVIEW');

      expect(report.snapshot?.products).toEqual([
        {
          productId: PRODUCT_ID,
          isActive: true,
          projectedStock: 100,
          physicalOwned: '100',
          availableStateQuantity: '80',
          custodyQuantity: '20',
        },
      ]);

      expect(report.snapshot?.batches[0]).toEqual(
        expect.objectContaining({
          batchId: BATCH_ID,
          projectedAvailable: 80,
          physicalAvailable: '80',
        }),
      );

      expect(report.findings).toHaveLength(1);
    });

    it('blocks product stock mismatches', async () => {
      const source = createSource();
      source.snapshot.products[0].stock = 120;

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');
      expect(report.findings).toContainEqual({
        code: 'PRODUCT_STOCK_MISMATCH',
        severity: 'BLOCKING',
        productId: PRODUCT_ID,
        expected: '120',
        observed: '100',
      });
    });

    it('blocks batch quantity mismatches', async () => {
      const source = createSource();
      source.snapshot.batches[0].availableQuantity = 75;

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');
      expect(report.findings).toContainEqual({
        code: 'BATCH_QUANTITY_MISMATCH',
        severity: 'BLOCKING',
        productId: PRODUCT_ID,
        batchId: BATCH_ID,
        expected: '75',
        observed: '80',
      });
    });

    it('reconciles inactive products and expired batches', async () => {
      const source = createSource();

      source.snapshot.products[0].isActive = false;
      source.snapshot.batches[0].isActive = false;
      source.snapshot.batches[0].expirationDate = new Date(
        '2025-01-01T00:00:00.000Z',
      );

      const report = await diagnose(source);

      expect(report.status).toBe('REVIEW');

      expect(report.snapshot?.products[0]).toEqual(
        expect.objectContaining({
          isActive: false,
          physicalOwned: '100',
          availableStateQuantity: '80',
        }),
      );

      expect(report.snapshot?.batches[0]).toEqual(
        expect.objectContaining({
          isActive: false,
          expirationDate: '2025-01-01',
          physicalAvailable: '80',
        }),
      );

      expect(report.findings).toHaveLength(1);
    });

    it('reconciles zero stock without positions', async () => {
      const source = createSource();

      source.snapshot.products[0].stock = 0;
      source.snapshot.batches[0].availableQuantity = 0;
      source.snapshot.positions = [];

      const report = await diagnose(source);

      expect(report.status).toBe('READY');
      expect(report.findings).toEqual([]);

      expect(report.snapshot?.products[0].physicalOwned).toBe('0');

      expect(report.snapshot?.batches[0].physicalAvailable).toBe('0');
    });

    it('reconciles unbatched stock and preserves expiration', async () => {
      const source = createSource();

      source.snapshot.products[0].stock = 80;
      source.snapshot.batches = [];
      source.snapshot.positions = [
        {
          ...source.snapshot.positions[0],
          inventoryBatchId: null,
          expirationDate: new Date('2027-06-30T00:00:00.000Z'),
        },
      ];

      const report = await diagnose(source);

      expect(report.status).toBe('REVIEW');
      expect(report.snapshot?.batches).toEqual([]);

      expect(report.snapshot?.positions[0]).toEqual(
        expect.objectContaining({
          inventoryBatchId: null,
          expirationDate: '2027-06-30',
        }),
      );
    });
  });

  describe('physical location readiness', () => {
    it('identifies positive unassigned AVAILABLE stock', async () => {
      const report = await diagnose();

      expect(report.findings).toContainEqual({
        code: 'UNASSIGNED_AVAILABLE_POSITION',
        severity: 'REVIEW',
        productId: PRODUCT_ID,
        positionId: POSITION_ID,
        observed: '80',
      });
    });

    it('does not classify custody as unassigned warehouse stock', async () => {
      const source = createSource();

      source.snapshot.products[0].stock = 20;
      source.snapshot.batches[0].availableQuantity = 0;
      source.snapshot.positions = [source.snapshot.positions[1]];

      const report = await diagnose(source);

      expect(report.status).toBe('READY');
      expect(report.findings).toEqual([]);

      expect(report.snapshot?.products[0].custodyQuantity).toBe('20');

      expect(report.snapshot?.positions[0]).toEqual(
        expect.objectContaining({
          positionId: CUSTODY_ID,
          state: 'CUSTODY',
          contextType: 'HEALTHCARE_CASE',
          contextId: 'case-001',
          warehouseId: null,
          storageLocationId: null,
          revision: 2,
        }),
      );
    });

    it('blocks unexpectedly localized positions', async () => {
      const source = createSource();

      source.snapshot.positions[0].warehouseId = WAREHOUSE_ID;

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');

      expect(report.findings).toContainEqual({
        code: 'UNEXPECTED_LOCALIZED_POSITION',
        severity: 'BLOCKING',
        productId: PRODUCT_ID,
        positionId: POSITION_ID,
      });
    });

    it('blocks companies without warehouses', async () => {
      const source = createSource();
      source.snapshot.warehouses = [];

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');

      expect(report.findings).toContainEqual({
        code: 'NO_WAREHOUSE_CONFIGURED',
        severity: 'BLOCKING',
      });
    });

    it('returns organization without assigning stock', async () => {
      const report = await diagnose();

      expect(report.snapshot?.warehouses).toEqual([
        {
          warehouseId: WAREHOUSE_ID,
          branchId: BRANCH_ID,
          storageLocationIds: [LOCATION_ID],
        },
      ]);

      expect(
        report.snapshot?.positions.every(
          (position) =>
            position.warehouseId === null &&
            position.storageLocationId === null,
        ),
      ).toBe(true);
    });

    it.each(['SERIALIZED', 'ASSET'] as const)(
      'blocks physical quantity positions for %s products',
      async (tracking) => {
        const source = createSource();

        source.snapshot.products[0].inventoryTracking = tracking;

        const report = await diagnose(source);

        expect(report.status).toBe('BLOCKED');
        expect(report.snapshot?.products).toEqual([]);

        expect(report.findings).toContainEqual({
          code: 'UNSUPPORTED_POSITION_TRACKING',
          severity: 'BLOCKING',
          productId: PRODUCT_ID,
          positionId: POSITION_ID,
          expected: 'QUANTITY',
          observed: tracking,
        });
      },
    );
  });

  describe('security and source integrity', () => {
    it('rejects foreign products', async () => {
      const source = createSource();

      source.snapshot.products[0].companyId = OTHER_COMPANY_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects foreign batches', async () => {
      const source = createSource();

      source.snapshot.batches[0].companyId = OTHER_COMPANY_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects foreign positions', async () => {
      const source = createSource();

      source.snapshot.positions[0].companyId = OTHER_COMPANY_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects foreign warehouses', async () => {
      const source = createSource();

      source.snapshot.warehouses[0].companyId = OTHER_COMPANY_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects locations belonging to another company', async () => {
      const source = createSource();

      source.snapshot.warehouses[0].locations[0].companyId = OTHER_COMPANY_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects positions without a matching batch', async () => {
      const source = createSource();
      source.snapshot.batches = [];

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('rejects locations associated with another warehouse', async () => {
      const source = createSource();

      source.snapshot.warehouses[0].locations[0].warehouseId = LOCATION_ID;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('blocks aggregate quantity overflow', async () => {
      const source = createSource();

      source.snapshot.positions[0].quantity = MAX_PHYSICAL_QUANTITY;

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');

      expect(report.findings).toContainEqual(
        expect.objectContaining({
          code: 'PHYSICAL_QUANTITY_LIMIT',
          severity: 'BLOCKING',
          productId: PRODUCT_ID,
        }),
      );
    });

    it('propagates read failures instead of reporting READY', async () => {
      jest
        .spyOn(service, 'readSnapshot')
        .mockRejectedValue(new Error('DATABASE_ERROR'));

      await expect(service.diagnose(db, COMPANY_ID)).rejects.toThrow(
        'DATABASE_ERROR',
      );
    });
  });

  describe('report contract', () => {
    it('produces deterministic results for the same snapshot', async () => {
      const source = createSource();

      const first = await diagnose(source);
      const second = await diagnose(source);

      expect(first).toEqual(second);
      expect(first.formatVersion).toBe(1);
      expect(first.observedAt).toBe(OBSERVED_AT);
      expect(first.companyId).toBe(COMPANY_ID);
    });

    it('serializes quantities without exposing bigint', async () => {
      const report = await diagnose();

      expect(() => JSON.stringify(report)).not.toThrow();
      expect(report.snapshot?.products[0].physicalOwned).toBe('100');
    });

    it('never authorizes location activation', async () => {
      const source = createSource();

      const review = await diagnose(source);

      source.snapshot.products[0].stock = 120;

      const blocked = await diagnose(source);

      source.snapshot.products[0].stock = 0;
      source.snapshot.batches[0].availableQuantity = 0;
      source.snapshot.positions = [];

      const ready = await diagnose(source);

      expect(review.status).toBe('REVIEW');
      expect(blocked.status).toBe('BLOCKED');
      expect(ready.status).toBe('READY');

      expect(review.activationAuthorized).toBe(false);
      expect(blocked.activationAuthorized).toBe(false);
      expect(ready.activationAuthorized).toBe(false);
    });
  });

  describe('snapshot transaction boundary', () => {
    it('requests a read-only RepeatableRead transaction with tenant-scoped reads', async () => {
      const source = createSource();

      const resolver = new InventoryAuthorityResolver();

      const resolve = jest
        .spyOn(resolver, 'resolve')
        .mockResolvedValue('PHYSICAL');

      const setReadOnly = jest.fn((query: TemplateStringsArray) => {
        expect(query.join('')).toBe('SET TRANSACTION READ ONLY');
        return Promise.resolve(0);
      });

      const queryClock = jest
        .fn()
        .mockResolvedValue([{ observedAt: new Date(OBSERVED_AT) }]);

      const productRead = jest.fn().mockResolvedValue(source.snapshot.products);

      const batchRead = jest.fn().mockResolvedValue(source.snapshot.batches);

      const positionRead = jest
        .fn()
        .mockResolvedValue(source.snapshot.positions);

      const warehouseRead = jest
        .fn()
        .mockResolvedValue(source.snapshot.warehouses);

      const tx = {
        $executeRaw: setReadOnly,
        $queryRaw: queryClock,
        product: { findMany: productRead },
        inventoryBatch: { findMany: batchRead },
        inventoryPosition: { findMany: positionRead },
        warehouse: { findMany: warehouseRead },
      } as unknown as Prisma.TransactionClient;

      const transaction = jest.fn(
        async (
          action: (client: Prisma.TransactionClient) => Promise<unknown>,
        ) => action(tx),
      );

      const database = {
        $transaction: transaction,
      } as unknown as PrismaClient;

      const snapshotService = new InventoryLocationReadinessService(resolver);

      const result = await snapshotService.readSnapshot(database, COMPANY_ID);

      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'RepeatableRead',
        maxWait: 5000,
        timeout: 60000,
      });

      expect(setReadOnly).toHaveBeenCalledTimes(1);

      expect(setReadOnly.mock.invocationCallOrder[0]).toBeLessThan(
        resolve.mock.invocationCallOrder[0],
      );

      expect(resolve).toHaveBeenCalledWith(tx, COMPANY_ID);

      for (const read of [
        productRead,
        batchRead,
        positionRead,
        warehouseRead,
      ]) {
        expect(read).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { companyId: COMPANY_ID },
            orderBy: { id: 'asc' },
          }),
        );
      }

      expect(warehouseRead).toHaveBeenCalledWith({
        where: { companyId: COMPANY_ID },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          companyId: true,
          branchId: true,
          locations: {
            where: { companyId: COMPANY_ID },
            orderBy: { id: 'asc' },
            select: {
              id: true,
              companyId: true,
              warehouseId: true,
            },
          },
        },
      });

      expect(result).toEqual(source);
    });
  });

  describe('additional readiness edge cases', () => {
    it('does not report retained zero AVAILABLE positions as unassigned stock', async () => {
      const source = createSource();

      source.snapshot.products[0].stock = 20;
      source.snapshot.batches[0].availableQuantity = 0;
      source.snapshot.positions[0].quantity = 0;

      const report = await diagnose(source);

      expect(report.status).toBe('READY');
      expect(report.findings).toEqual([]);
      expect(report.snapshot?.positions).toHaveLength(2);
      expect(report.snapshot?.products[0].physicalOwned).toBe('20');
      expect(report.snapshot?.products[0].availableStateQuantity).toBe('0');
      expect(report.snapshot?.products[0].custodyQuantity).toBe('20');
      expect(report.activationAuthorized).toBe(false);
    });

    it('rejects a batch associated with a different product', async () => {
      const source = createSource();

      const otherProductId = '20000000-0000-4000-8000-000000000002';

      source.snapshot.products.push({
        ...source.snapshot.products[0],
        id: otherProductId,
        stock: 0,
      });

      source.snapshot.batches[0].productId = otherProductId;

      await expect(diagnose(source)).rejects.toThrow(
        'LOCATION_READINESS_SOURCE_INTEGRITY',
      );
    });

    it('blocks an empty physical inventory without configured warehouses', async () => {
      const source = createSource();

      source.snapshot.products[0].stock = 0;
      source.snapshot.batches[0].availableQuantity = 0;
      source.snapshot.positions = [];
      source.snapshot.warehouses = [];

      const report = await diagnose(source);

      expect(report.status).toBe('BLOCKED');
      expect(report.findings).toEqual([
        {
          code: 'NO_WAREHOUSE_CONFIGURED',
          severity: 'BLOCKING',
        },
      ]);
      expect(report.activationAuthorized).toBe(false);
    });
  });
});
