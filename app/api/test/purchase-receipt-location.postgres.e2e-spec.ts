import { inventoryAuthorityFence } from '../src/inventory/physical/inventory-authority-fence';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { CompanySequenceAllocatorService } from '../src/company-sequences/company-sequence-allocator.service';
import { EquipmentAssetCodeService } from '../src/equipment/equipment-asset-code.service';
import { EquipmentProvisioningService } from '../src/equipment/equipment-provisioning.service';
import { InventoryAuthorityTransactionService } from '../src/inventory/physical/inventory-authority-transaction.service';
import { InventoryCompatibilityHistoryService } from '../src/inventory/physical/inventory-compatibility-history.service';
import { InventoryCompatibilityProjectionService } from '../src/inventory/physical/inventory-compatibility-projection.service';
import { PhysicalInventoryRepository } from '../src/inventory/physical/physical-inventory.repository';
import { PhysicalInventoryService } from '../src/inventory/physical/physical-inventory.service';
import { ReceiptPhysicalIntegrationService } from '../src/inventory/physical/receipt-physical-integration.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PurchaseReceiptsService } from '../src/purchases-receipts/purchases-receipts.service';
import { companyLocalDay } from '../src/inventory/physical/physical-expiration-policy';
import { PhysicalResult } from '../src/inventory/physical/physical-inventory.contract';
import { ReceiptHistoryItem } from '../src/inventory/physical/inventory-compatibility-history.service';

import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';
import { ForbiddenException } from '@nestjs/common';
import { replaceBranchAccessInTransaction } from '../src/branch-access/branch-access.service';
type ContainerMetadata = {
  Id: string;
  Name: string;
  State: { Running: boolean };
  Config: {
    Labels: Record<string, string>;
    Env: string[];
  };
  HostConfig: {
    AutoRemove: boolean;
    Tmpfs: Record<string, string>;
  };
  Mounts: { Type: string; Destination: string }[];
  NetworkSettings: {
    Ports: Record<string, { HostIp: string; HostPort: string }[] | undefined>;
  };
};

const enabled = process.env.RUN_INV_V2_08_POSTGRES === '1';
const describePg = enabled ? describe : describe.skip;

describePg('INV-V2-08 localized purchase receipts', () => {
  jest.setTimeout(30000);

  let db: PrismaClient;
  beforeAll(async () => {
    const raw = process.env.INV_V2_08_DATABASE_URL;
    const containerId = process.env.INV_V2_08_CONTAINER_ID;
    const runId = process.env.INV_V2_08_RUN_ID;

    if (
      !raw ||
      process.env.DATABASE_URL !== raw ||
      !containerId ||
      !/^[a-f0-9]{64}$/.test(containerId) ||
      !runId ||
      !/^[a-f0-9]{24}$/.test(runId)
    ) {
      throw new Error('Dedicated isolated runner required');
    }

    if (!URL.canParse(raw))
      throw new Error('Unsafe PostgreSQL integration target');
    const url = new URL(raw);
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      !/^[1-9]\d{0,4}$/.test(url.port) ||
      Number(url.port) > 65535 ||
      ['5432', '5433', '5434'].includes(url.port) ||
      url.pathname !== '/zaping_inv_v2_08_test' ||
      url.username !== 'zaping_inv_v2_08' ||
      !/^[a-f0-9]{48}$/.test(url.password) ||
      url.search !== '?schema=public&connection_limit=8' ||
      url.hash
    ) {
      throw new Error('Unsafe PostgreSQL integration target');
    }

    const dockerEnv = { ...process.env };
    delete dockerEnv.DOCKER_HOST;
    delete dockerEnv.DOCKER_CONTEXT;
    const dockerOptions = {
      env: dockerEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    } satisfies ExecFileSyncOptionsWithStringEncoding;
    const endpoint = execFileSync(
      'docker',
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      dockerOptions,
    ).trim();
    if (!/^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/.test(endpoint)) {
      throw new Error('A local Docker endpoint is required');
    }

    const metadata = JSON.parse(
      execFileSync(
        'docker',
        ['inspect', '--format', '{{json .}}', containerId],
        dockerOptions,
      ),
    ) as ContainerMetadata;

    const ports = metadata.NetworkSettings.Ports['5432/tcp'];

    if (
      metadata.Id !== containerId ||
      metadata.Name !== `/zaping-inv-v2-08-${runId}` ||
      !metadata.State.Running ||
      !metadata.HostConfig.AutoRemove ||
      metadata.Config.Labels['zaping.ticket'] !== 'INV-V2-08' ||
      metadata.Config.Labels['zaping.test.run'] !== runId ||
      !metadata.Config.Env.includes('POSTGRES_DB=zaping_inv_v2_08_test') ||
      !metadata.HostConfig.Tmpfs?.['/var/lib/postgresql/data'] ||
      metadata.Mounts.some(
        (mount) =>
          mount.Type !== 'tmpfs' ||
          mount.Destination !== '/var/lib/postgresql/data',
      ) ||
      ports?.length !== 1 ||
      ports[0].HostIp !== '127.0.0.1' ||
      ports[0].HostPort !== url.port
    ) {
      throw new Error('Unsafe PostgreSQL integration target');
    }

    db = new PrismaClient({ datasourceUrl: raw });

    const [identity] = await db.$queryRaw<
      {
        database: string;
        role: string;
        port: number;
        superuser: boolean;
        canCreateDb: boolean;
        canCreateRole: boolean;
        replication: boolean;
        canUpdateProduct: boolean;
        marker: string | null;
        version: number;
      }[]
    >`
      SELECT current_database() AS database,
             current_user AS role,
             inet_server_port() AS port,
             rolsuper AS superuser,
             rolcreatedb AS "canCreateDb",
             rolcreaterole AS "canCreateRole",
             rolreplication AS replication,
             has_table_privilege(current_user, 'public."Product"', 'UPDATE')
               AS "canUpdateProduct",
             shobj_description(
               (SELECT oid FROM pg_database WHERE datname = current_database()),
               'pg_database'
             ) AS marker,
             current_setting('server_version_num')::int AS version
      FROM pg_roles
      WHERE rolname = current_user
    `;

    expect(identity.database).toBe('zaping_inv_v2_08_test');
    expect(identity.role).toBe('zaping_inv_v2_08');
    expect(identity.port).toBe(5432);
    expect(identity.superuser).toBe(false);
    expect(identity.canCreateDb).toBe(false);
    expect(identity.canCreateRole).toBe(false);
    expect(identity.replication).toBe(false);
    expect(identity.canUpdateProduct).toBe(true);
    expect(identity.marker).toBe(runId);
    expect(identity.version).toBeGreaterThanOrEqual(160000);
    expect(identity.version).toBeLessThan(170000);

    const phase = process.env.INV_V2_08_PHASE;

    expect(['A', 'B']).toContain(phase);

    expect(await db.company.count()).toBe(phase === 'A' ? 0 : 1);

    const [barrier] = await db.$queryRaw<{ active: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public."InventoryPosition"'::regclass
        AND conname = 'InventoryPosition_location_activation_check'
        AND convalidated
    ) AS active`;

    expect(barrier.active).toBe(phase === 'A');
  });
  async function fixture(
    lotTracking: 'NONE' | 'OPTIONAL' | 'REQUIRED' = 'REQUIRED',
  ) {
    const companyId = randomUUID();
    const actorId = randomUUID();
    const productId = randomUUID();
    await db.company.create({
      data: {
        id: companyId,
        name: 'W1 isolated fixture',
        rfc: companyId,
        timezone: 'Pacific/Kiritimati',
      },
    });
    await db.user.create({
      data: {
        id: actorId,
        companyId,
        firstName: 'W1',
        lastName: 'CI',
        email: `${actorId}@example.invalid`,
        passwordHash: 'NOT-A-LOGIN',
        role: 'WAREHOUSE',
      },
    });
    await db.product.create({
      data: {
        id: productId,
        companyId,
        sku: productId,
        name: 'W1 QUANTITY',
        inventoryTracking: 'QUANTITY',
        lotTracking,
        stock: 0,
      },
    });
    const supplier = await db.supplier.create({
      data: { companyId, name: 'W1 supplier' },
    });
    const purchase = await db.purchase.create({
      data: {
        companyId,
        supplierId: supplier.id,
        folio: randomUUID(),
        status: 'CONFIRMED',
        subtotal: 400,
        iva: 0,
        total: 400,
        items: {
          create: [{ productId, quantity: 20, price: 20, subtotal: 400 }],
        },
      },
      include: { items: true },
    });
    return {
      companyId,
      actorId,
      productId,
      purchase,
      purchaseItemId: purchase.items[0].id,
    };
  }

  function services(
    client = db,
    history = new InventoryCompatibilityHistoryService(),
    physical = new PhysicalInventoryService(new PhysicalInventoryRepository()),
  ) {
    const equipment = new EquipmentProvisioningService(
      new EquipmentAssetCodeService(new CompanySequenceAllocatorService()),
    );
    const integration = new ReceiptPhysicalIntegrationService(
      new PhysicalInventoryRepository(),
      physical,
      new InventoryCompatibilityProjectionService(),
      history,
      equipment,
    );
    // Same selector isolation as the historical smoke; no Prisma/SQL mocks.
    const authority = {
      run: <T>(
        company: string,
        action: (
          tx: Prisma.TransactionClient,
          mode: 'LEGACY' | 'PHYSICAL',
        ) => Promise<T>,
      ) =>
        client.$transaction(
          async (tx) => {
            await inventoryAuthorityFence(tx, company, 'shared');
            return action(tx, 'PHYSICAL');
          },
          {
            isolationLevel: 'ReadCommitted',
            maxWait: 5000,
            timeout: 15000,
          },
        ),
    } as InventoryAuthorityTransactionService;
    return {
      physical,
      integration,
      authority,
      receipts: new PurchaseReceiptsService(
        client as PrismaService,
        equipment,
        authority,
        integration,
      ),
    };
  }

  const day = (offset: number) => {
    const today = companyLocalDay('Pacific/Kiritimati', new Date());
    return new Date(
      new Date(`${today}T00:00:00.000Z`).getTime() + offset * 86400000,
    )
      .toISOString()
      .slice(0, 10);
  };

  async function assertEmpty(f: Awaited<ReturnType<typeof fixture>>) {
    const where = { companyId: f.companyId };
    expect(await db.purchaseReceipt.count({ where })).toBe(0);
    expect(await db.purchaseReceiptItem.count({ where })).toBe(0);
    expect(await db.idempotencyRecord.count({ where })).toBe(0);
    expect(await db.inventoryPhysicalEffect.count({ where })).toBe(0);
    expect(await db.inventoryPhysicalEffectLine.count({ where })).toBe(0);
    expect(await db.inventoryMovement.count({ where })).toBe(0);
    expect(await db.inventoryPosition.count({ where })).toBe(0);
    expect(await db.inventoryBatch.count({ where })).toBe(0);
    expect(
      (await db.product.findUniqueOrThrow({ where: { id: f.productId } }))
        .stock,
    ).toBe(0);
    expect(
      (await db.purchase.findUniqueOrThrow({ where: { id: f.purchase.id } }))
        .status,
    ).toBe('CONFIRMED');
  }

  afterAll(async () => {
    await db?.$disconnect();
  });

  async function localizedFixture() {
    const f = await fixture('OPTIONAL');

    const primary = await db.branch.create({
      data: {
        companyId: f.companyId,
        code: 'A',
        name: 'Primary',
      },
    });

    const secondary = await db.branch.create({
      data: {
        companyId: f.companyId,
        code: 'B',
        name: 'Secondary',
      },
    });

    const warehouse = await db.warehouse.create({
      data: {
        companyId: f.companyId,
        branchId: secondary.id,
        code: 'WH-A',
        name: 'Warehouse A',
      },
    });

    const secondWarehouse = await db.warehouse.create({
      data: {
        companyId: f.companyId,
        branchId: secondary.id,
        code: 'WH-B',
        name: 'Warehouse B',
      },
    });

    const location = await db.storageLocation.create({
      data: {
        companyId: f.companyId,
        warehouseId: warehouse.id,
        code: 'BIN-A',
        name: 'Bin A',
      },
    });

    const adminId = randomUUID();

    const admin = await db.user.create({
      data: {
        id: adminId,
        companyId: f.companyId,
        firstName: 'INV-V2',
        lastName: 'Fixture',
        email: adminId + '@example.invalid',
        passwordHash: 'NOT-A-CREDENTIAL',
        role: 'ADMIN',
      },
    });

    async function grant(version: number, operate: boolean) {
      return db.$transaction(
        (tx) =>
          replaceBranchAccessInTransaction(tx, admin, f.actorId, {
            version,
            primaryBranchId: primary.id,
            grants: [
              {
                branchId: primary.id,
                canRead: true,
                canOperate: true,
              },
              {
                branchId: secondary.id,
                canRead: true,
                canOperate: operate,
              },
            ],
          }),
        { isolationLevel: 'ReadCommitted' },
      );
    }

    await grant(0, true);

    const dto = {
      purchaseId: f.purchase.id,
      warehouseId: warehouse.id,
      items: [
        {
          purchaseItemId: f.purchaseItemId,
          quantityReceived: 2,
        },
      ],
    };

    return {
      ...f,
      warehouse,
      secondWarehouse,
      location,
      dto,
      grant,
    };
  }

  type LocalizedFixture = Awaited<ReturnType<typeof localizedFixture>>;

  async function assertStock(
    f: LocalizedFixture,
    quantity: number,
    receipts: number,
  ) {
    const where = { companyId: f.companyId };

    const product = await db.product.findUniqueOrThrow({
      where: { id: f.productId },
    });

    expect(product.stock).toBe(quantity);

    expect(await db.purchaseReceipt.count({ where })).toBe(receipts);

    expect(await db.idempotencyRecord.count({ where })).toBe(receipts);

    expect(await db.inventoryPhysicalEffect.count({ where })).toBe(receipts);

    expect(await db.inventoryMovement.count({ where })).toBe(receipts);

    const positions = await db.inventoryPosition.findMany({
      where,
    });

    expect(positions.reduce((total, p) => total + p.quantity, 0)).toBe(
      quantity,
    );
  }

  it('PG-01: active barrier rejects localized credit atomically', async () => {
    const f = await localizedFixture();
    const { receipts } = services();

    await expect(
      receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        f.dto,
      ),
    ).rejects.toThrow();

    await expect(
      db.$executeRaw`
        INSERT INTO "InventoryPosition" (
          "id", "companyId", "productId", "warehouseId",
          "state", "quantity", "revision", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${f.companyId}, ${f.productId},
          ${f.warehouse.id}, 'AVAILABLE', 2, 1, now()
        )
      `,
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: {
        code: '23514',
        message: expect.stringContaining(
          'InventoryPosition_location_activation_check',
        ) as unknown,
      },
    });

    await assertEmpty(f);

    // Verify current-client legacy replay with all 66 migrations.
    const legacyDto = {
      purchaseId: f.dto.purchaseId,
      items: f.dto.items,
    };

    const legacyKey = randomUUID();

    const legacy = await receipts.create(
      f.companyId,
      f.actorId,
      legacyKey,
      legacyDto,
    );

    expect(legacy).toMatchObject({
      warehouseId: null,
      storageLocationId: null,
    });

    expect(
      (await receipts.create(f.companyId, f.actorId, legacyKey, legacyDto)).id,
    ).toBe(legacy.id);

    await assertStock(f, 2, 1);
  });

  it('PG-02: receives unbatched quantity into a warehouse', async () => {
    const f = await localizedFixture();

    const receipt = await services().receipts.createLocalizedReceipt(
      f.companyId,
      f.actorId,
      randomUUID(),
      f.dto,
    );

    expect(receipt).toMatchObject({
      warehouseId: f.warehouse.id,
      storageLocationId: null,
    });

    const position = await db.inventoryPosition.findFirstOrThrow({
      where: { companyId: f.companyId },
    });

    expect(position).toMatchObject({
      warehouseId: f.warehouse.id,
      storageLocationId: null,
      inventoryBatchId: null,
      quantity: 2,
      revision: 1,
      state: 'AVAILABLE',
    });

    await assertStock(f, 2, 1);

    await services().receipts.createLocalizedReceipt(
      f.companyId,
      f.actorId,
      randomUUID(),
      f.dto,
    );

    expect(
      await db.inventoryPosition.findUniqueOrThrow({
        where: { id: position.id },
      }),
    ).toMatchObject({
      warehouseId: f.warehouse.id,
      quantity: 4,
      revision: 2,
    });

    expect(
      await db.inventoryPosition.count({
        where: { companyId: f.companyId },
      }),
    ).toBe(1);

    await assertStock(f, 4, 2);
  });

  it('PG-03: receives a real lot into an internal location', async () => {
    const f = await localizedFixture();

    await services().receipts.createLocalizedReceipt(
      f.companyId,
      f.actorId,
      randomUUID(),
      {
        ...f.dto,
        storageLocationId: f.location.id,
        items: [
          {
            ...f.dto.items[0],
            lotNumber: 'INV-V2-LOT',
            expirationDate: day(2),
          },
        ],
      },
    );

    const batch = await db.inventoryBatch.findFirstOrThrow({
      where: { companyId: f.companyId },
    });

    expect(batch).toMatchObject({
      lotNumber: 'INV-V2-LOT',
      initialQuantity: 2,
      availableQuantity: 2,
    });

    const position = await db.inventoryPosition.findFirstOrThrow({
      where: { companyId: f.companyId },
    });

    expect(position).toMatchObject({
      warehouseId: f.warehouse.id,
      storageLocationId: f.location.id,
      inventoryBatchId: batch.id,
      quantity: 2,
    });

    await assertStock(f, 2, 1);

    const committed = await db.purchaseReceipt.findFirstOrThrow({
      where: { companyId: f.companyId },
    });

    await expect(
      db.$executeRaw`
        UPDATE "PurchaseReceipt"
        SET "warehouseId" = ${f.secondWarehouse.id},
            "storageLocationId" = NULL
        WHERE "id" = ${committed.id}
      `,
    ).rejects.toMatchObject({
      code: 'P2010',
      meta: {
        code: '23514',
      },
    });

    expect(
      await db.purchaseReceipt.findUniqueOrThrow({
        where: { id: committed.id },
      }),
    ).toMatchObject({
      warehouseId: f.warehouse.id,
      storageLocationId: f.location.id,
    });
  });

  it('PG-04: keeps partial receipts in separate warehouses', async () => {
    const f = await localizedFixture();
    const { receipts } = services();

    for (const warehouse of [f.warehouse, f.secondWarehouse]) {
      await receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        { ...f.dto, warehouseId: warehouse.id },
      );
    }

    const positions = await db.inventoryPosition.findMany({
      where: { companyId: f.companyId },
    });

    expect(positions).toHaveLength(2);
    expect(positions.map((p) => p.warehouseId).sort()).toEqual(
      [f.warehouse.id, f.secondWarehouse.id].sort(),
    );
    expect(positions.every((p) => p.quantity === 2)).toBe(true);

    expect(
      await db.purchase.findUniqueOrThrow({
        where: { id: f.purchase.id },
      }),
    ).toMatchObject({ status: 'PARTIALLY_RECEIVED' });

    await assertStock(f, 4, 2);
  });

  it('PG-05: replays once and rejects a changed destination', async () => {
    const f = await localizedFixture();
    const { receipts } = services();
    const key = randomUUID();

    const first = await receipts.createLocalizedReceipt(
      f.companyId,
      f.actorId,
      key,
      f.dto,
    );

    const replay = await receipts.createLocalizedReceipt(
      f.companyId,
      f.actorId,
      key,
      f.dto,
    );

    expect(replay.id).toBe(first.id);

    await expect(
      receipts.createLocalizedReceipt(f.companyId, f.actorId, key, {
        ...f.dto,
        warehouseId: f.secondWarehouse.id,
      }),
    ).rejects.toThrow();

    await assertStock(f, 2, 1);
  });

  it('PG-06: revoked OPERATE denies a committed replay', async () => {
    const f = await localizedFixture();
    const { receipts } = services();
    const key = randomUUID();

    await receipts.createLocalizedReceipt(f.companyId, f.actorId, key, f.dto);

    await f.grant(1, false);

    await expect(
      receipts.createLocalizedReceipt(f.companyId, f.actorId, key, f.dto),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // The primary branch remains authorized after revocation.
    const primary = await db.branch.findFirstOrThrow({
      where: {
        companyId: f.companyId,
        code: 'A',
      },
    });

    const allowedWarehouse = await db.warehouse.create({
      data: {
        companyId: f.companyId,
        branchId: primary.id,
        code: 'WH-ALLOWED',
        name: 'Authorized warehouse',
      },
    });

    // An authorized requested destination cannot mask
    // the revoked destination of the committed receipt.
    await expect(
      receipts.createLocalizedReceipt(f.companyId, f.actorId, key, {
        ...f.dto,
        warehouseId: allowedWarehouse.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      receipts.create(f.companyId, f.actorId, key, {
        purchaseId: f.dto.purchaseId,
        items: f.dto.items,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await assertStock(f, 2, 1);
  });

  it('PG-07: rejects a location from another warehouse', async () => {
    const f = await localizedFixture();

    await expect(
      services().receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        {
          ...f.dto,
          warehouseId: f.secondWarehouse.id,
          storageLocationId: f.location.id,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await assertEmpty(f);
  });

  it('PG-08: rejects a warehouse from another tenant', async () => {
    const f = await localizedFixture();
    const foreign = await localizedFixture();

    await expect(
      services().receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        {
          ...f.dto,
          warehouseId: foreign.warehouse.id,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await assertEmpty(f);
    await assertEmpty(foreign);
  });

  it('PG-09: concurrent requests produce one receipt and credit', async () => {
    const f = await localizedFixture();
    const { receipts } = services();
    const key = randomUUID();

    const results = await Promise.all([
      receipts.createLocalizedReceipt(f.companyId, f.actorId, key, f.dto),
      receipts.createLocalizedReceipt(f.companyId, f.actorId, key, f.dto),
    ]);

    expect(results[0].id).toBe(results[1].id);

    await assertStock(f, 2, 1);
  });

  it('PG-10: rolls back localized credit after real history writes', async () => {
    const f = await localizedFixture();

    let reached = false;

    class FailingHistory extends InventoryCompatibilityHistoryService {
      override async write(
        tx: Prisma.TransactionClient,
        result: PhysicalResult,
        items: ReceiptHistoryItem[],
      ) {
        await super.write(tx, result, items);

        expect(
          await tx.inventoryMovement.count({
            where: { companyId: f.companyId },
          }),
        ).toBe(1);

        reached = true;
        throw new Error('INV_V2_08_POST_HISTORY_FAULT');
      }
    }

    await expect(
      services(db, new FailingHistory()).receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        {
          ...f.dto,
          items: [
            {
              ...f.dto.items[0],
              lotNumber: 'ROLLBACK-LOT',
            },
          ],
        },
      ),
    ).rejects.toThrow('INV_V2_08_POST_HISTORY_FAULT');

    expect(reached).toBe(true);
    await assertEmpty(f);
  });

  it('PG-11: rejects localized ASSET receipts', async () => {
    const f = await localizedFixture();

    await db.product.update({
      where: { id: f.productId },
      data: { inventoryTracking: 'ASSET' },
    });

    await expect(
      services().receipts.createLocalizedReceipt(
        f.companyId,
        f.actorId,
        randomUUID(),
        f.dto,
      ),
    ).rejects.toThrow();

    await assertEmpty(f);
  });

  it('PG-12: generic credits cannot use a localized target', async () => {
    const f = await localizedFixture();

    await expect(
      db.$transaction((tx) =>
        services().physical.creditAvailable(
          tx,
          {
            companyId: f.companyId,
            actorId: f.actorId,
            origin: {
              type: 'GENERIC_TEST',
              id: randomUUID(),
              operation: 'CREDIT',
            },
          },
          [
            {
              target: {
                productId: f.productId,
                inventoryBatchId: null,
                state: 'AVAILABLE',
                contextType: null,
                contextId: null,
                warehouseId: f.warehouse.id,
              },
              quantity: 2,
            },
          ],
        ),
      ),
    ).rejects.toThrow();

    await assertEmpty(f);
  });
});
