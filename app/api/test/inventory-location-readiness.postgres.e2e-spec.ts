import { randomUUID } from 'node:crypto';
import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';
import { Prisma, PrismaClient } from '@prisma/client';
import { InventoryAuthorityResolver } from '../src/inventory/physical/inventory-authority-resolver';
import { InventoryLocationReadinessService } from '../src/inventory/physical/inventory-location-readiness.service';
import { PhysicalInventoryRepository } from '../src/inventory/physical/physical-inventory.repository';
import { PhysicalInventoryService } from '../src/inventory/physical/physical-inventory.service';
import { InventoryCompatibilityProjectionService } from '../src/inventory/physical/inventory-compatibility-projection.service';
import type {
  PhysicalRequest,
  PositionKey,
} from '../src/inventory/physical/physical-inventory.contract';

const enabled = process.env.RUN_INV_V2_06_POSTGRES === '1';
const suite = enabled ? describe : describe.skip;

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

suite('INV-V2-06 isolated PostgreSQL readiness', () => {
  jest.setTimeout(30000);

  let db: PrismaClient;
  let other: PrismaClient;

  const readiness = new InventoryLocationReadinessService();

  const physical = new PhysicalInventoryService(
    new PhysicalInventoryRepository(),
  );

  const projection = new InventoryCompatibilityProjectionService();

  beforeAll(async () => {
    const raw = process.env.INV_V2_06_DATABASE_URL;
    const containerId = process.env.INV_V2_06_CONTAINER_ID;
    const runId = process.env.INV_V2_06_RUN_ID;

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
      url.pathname !== '/zaping_inv_v2_06_test' ||
      url.username !== 'zaping_inv_v2_06' ||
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
      metadata.Name !== `/zaping-inv-v2-06-${runId}` ||
      !metadata.State.Running ||
      !metadata.HostConfig.AutoRemove ||
      metadata.Config.Labels['zaping.ticket'] !== 'INV-V2-06' ||
      metadata.Config.Labels['zaping.test.run'] !== runId ||
      !metadata.Config.Env.includes('POSTGRES_DB=zaping_inv_v2_06_test') ||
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

    expect(identity.database).toBe('zaping_inv_v2_06_test');
    expect(identity.role).toBe('zaping_inv_v2_06');
    expect(identity.port).toBe(5432);
    expect(identity.superuser).toBe(false);
    expect(identity.canCreateDb).toBe(false);
    expect(identity.canCreateRole).toBe(false);
    expect(identity.replication).toBe(false);
    expect(identity.canUpdateProduct).toBe(true);
    expect(identity.marker).toBe(runId);
    expect(identity.version).toBeGreaterThanOrEqual(160000);
    expect(identity.version).toBeLessThan(170000);

    expect(await db.company.count()).toBe(0);

    other = new PrismaClient({ datasourceUrl: raw });

    await other.$connect();
  });

  afterAll(async () => {
    await other?.$disconnect();
    await db?.$disconnect();
  });

  async function apply(client: PrismaClient, request: PhysicalRequest) {
    return client.$transaction(
      async (tx) => {
        const result = await physical.apply(tx, request);

        await projection.apply(tx, request.companyId, result);

        return result;
      },
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  }

  function origin(operation: string) {
    return {
      type: 'INV_V2_06_TEST',
      id: randomUUID(),
      operation,
    };
  }

  async function fixture(authority: 'LEGACY' | 'CUTOVER' | 'PHYSICAL') {
    const companyId = randomUUID();
    const actorId = randomUUID();
    const productId = randomUUID();

    await db.company.create({
      data: {
        id: companyId,
        name: 'INV-V2-06 fixture',
        rfc: companyId,
      },
    });

    await db.user.create({
      data: {
        id: actorId,
        companyId,
        firstName: 'Isolated',
        lastName: 'Fixture',
        email: `${actorId}@example.invalid`,
        passwordHash: 'NOT-A-CREDENTIAL',
        role: 'ADMIN',
      },
    });

    await db.product.create({
      data: {
        id: productId,
        companyId,
        sku: productId,
        name: 'Readiness fixture',
        inventoryTracking: 'QUANTITY',
        lotTracking: 'OPTIONAL',
        stock: authority === 'PHYSICAL' ? 0 : 100,
      },
    });

    const branch = await db.branch.create({
      data: {
        companyId,
        code: 'TEST',
        name: 'Test branch',
      },
    });

    const warehouse = await db.warehouse.create({
      data: {
        companyId,
        branchId: branch.id,
        code: 'WH-01',
        name: 'Test warehouse',
      },
    });

    const location = await db.storageLocation.create({
      data: {
        companyId,
        warehouseId: warehouse.id,
        code: 'LOC-01',
        name: 'Test location',
      },
    });

    if (authority === 'CUTOVER') {
      await db.inventoryCutover.create({
        data: {
          companyId,
          initiatedBy: actorId,
          status: 'PRECHECK',
        },
      });
    }

    if (authority === 'PHYSICAL') {
      const now = new Date();

      // Structural test fixture only.
      // This does not execute the production cutover protocol.
      await db.inventoryCutover.create({
        data: {
          companyId,
          initiatedBy: actorId,
          approvedBy: actorId,
          activatedBy: actorId,
          activatedAt: now,
          manifestLockedAt: now,
          status: 'PHYSICAL_ACTIVE',
          manifestDigest: 'a'.repeat(64),
          snapshotFingerprint: 'b'.repeat(64),
          baselineBuild: 'inv-v2-06-test-only',
        },
      });
    }

    return {
      companyId,
      actorId,
      productId,
      branchId: branch.id,
      warehouseId: warehouse.id,
      locationId: location.id,
    };
  }

  async function physicalFixture() {
    const f = await fixture('PHYSICAL');

    const batch = await db.inventoryBatch.create({
      data: {
        companyId: f.companyId,
        productId: f.productId,
        lotNumber: 'LOT-001',
        initialQuantity: 100,
        availableQuantity: 0,
      },
    });

    const available: PositionKey = {
      productId: f.productId,
      inventoryBatchId: batch.id,
      state: 'AVAILABLE',
      contextType: null,
      contextId: null,
    };

    const credit = await apply(db, {
      companyId: f.companyId,
      actorId: f.actorId,
      origin: origin('CREDIT'),
      operation: {
        kind: 'CREDIT',
        credits: [
          {
            target: available,
            quantity: 100,
          },
        ],
      },
    });

    const positionId = credit.effect.lines[0].positionId;

    const transfer = await apply(db, {
      companyId: f.companyId,
      actorId: f.actorId,
      origin: origin('TRANSFER'),
      operation: {
        kind: 'TRANSFER',
        transfers: [
          {
            sourceId: positionId,
            quantity: 20,
            target: {
              ...available,
              state: 'CUSTODY',
              contextType: 'TEST_HANDOFF',
              contextId: 'inv-v2-06-fixture',
            },
          },
        ],
      },
    });

    const custody = transfer.effect.lines.find((line) => line.delta > 0);

    if (!custody) {
      throw new Error('Expected custody effect');
    }

    return {
      ...f,
      batchId: batch.id,
      positionId,
      custodyId: custody.positionId,
    };
  }

  async function persistedState(companyId: string) {
    return {
      products: await db.product.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
      batches: await db.inventoryBatch.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
      positions: await db.inventoryPosition.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
      effects: await db.inventoryPhysicalEffect.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
      lines: await db.inventoryPhysicalEffectLine.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
      cutover: await db.inventoryCutover.findUnique({
        where: { companyId },
      }),
    };
  }

  it('PG-01: blocks real LEGACY authority', async () => {
    const f = await fixture('LEGACY');

    const report = await readiness.diagnose(db, f.companyId);

    expect(report.authority).toBe('LEGACY');
    expect(report.status).toBe('BLOCKED');
    expect(report.snapshot).toBeNull();
    expect(report.activationAuthorized).toBe(false);

    expect(report.findings).toEqual([
      {
        code: 'LEGACY_AUTHORITY',
        severity: 'BLOCKING',
      },
    ]);
  });

  it('PG-02: blocks real CUTOVER authority', async () => {
    const f = await fixture('CUTOVER');

    const report = await readiness.diagnose(db, f.companyId);

    expect(report.authority).toBe('CUTOVER');
    expect(report.status).toBe('BLOCKED');
    expect(report.snapshot).toBeNull();

    expect(report.findings).toEqual([
      {
        code: 'CUTOVER_IN_PROGRESS',
        severity: 'BLOCKING',
      },
    ]);
  });

  it('PG-03: reconciles physical stock, custody and expired batches', async () => {
    const f = await physicalFixture();

    await db.product.update({
      where: { id: f.productId },
      data: { isActive: false },
    });

    await db.inventoryBatch.update({
      where: { id: f.batchId },
      data: {
        isActive: false,
        expirationDate: new Date('2025-01-01T00:00:00.000Z'),
      },
    });

    const report = await readiness.diagnose(db, f.companyId);

    expect(report.authority).toBe('PHYSICAL');
    expect(report.status).toBe('REVIEW');

    expect(report.snapshot?.products).toEqual([
      {
        productId: f.productId,
        isActive: false,
        projectedStock: 100,
        physicalOwned: '100',
        availableStateQuantity: '80',
        custodyQuantity: '20',
      },
    ]);

    expect(report.snapshot?.batches).toEqual([
      {
        batchId: f.batchId,
        productId: f.productId,
        lotNumber: 'LOT-001',
        isActive: false,
        expirationDate: '2025-01-01',
        projectedAvailable: 80,
        physicalAvailable: '80',
      },
    ]);

    expect(report.findings).toEqual([
      {
        code: 'UNASSIGNED_AVAILABLE_POSITION',
        severity: 'REVIEW',
        productId: f.productId,
        positionId: f.positionId,
        observed: '80',
      },
    ]);

    expect(report.activationAuthorized).toBe(false);
  });

  it('PG-04: blocks persisted projection discrepancies', async () => {
    const f = await physicalFixture();

    // Deliberate inconsistency in isolated fixtures only.
    await db.product.update({
      where: { id: f.productId },
      data: { stock: 120 },
    });

    await db.inventoryBatch.update({
      where: { id: f.batchId },
      data: { availableQuantity: 75 },
    });

    const before = await persistedState(f.companyId);

    const report = await readiness.diagnose(db, f.companyId);

    expect(report.status).toBe('BLOCKED');

    expect(report.findings).toContainEqual({
      code: 'PRODUCT_STOCK_MISMATCH',
      severity: 'BLOCKING',
      productId: f.productId,
      expected: '120',
      observed: '100',
    });

    expect(report.findings).toContainEqual({
      code: 'BATCH_QUANTITY_MISMATCH',
      severity: 'BLOCKING',
      productId: f.productId,
      batchId: f.batchId,
      expected: '75',
      observed: '80',
    });
    expect(report.findings).toContainEqual({
      code: 'UNASSIGNED_AVAILABLE_POSITION',
      severity: 'REVIEW',
      productId: f.productId,
      positionId: f.positionId,
      observed: '80',
    });

    expect(await persistedState(f.companyId)).toEqual(before);
  });

  it('PG-05: isolates persisted data between companies', async () => {
    const a = await physicalFixture();
    const b = await physicalFixture();

    const reportA = await readiness.diagnose(db, a.companyId);
    const reportB = await readiness.diagnose(db, b.companyId);

    for (const [report, f, foreign] of [
      [reportA, a, b],
      [reportB, b, a],
    ] as const) {
      expect(report.companyId).toBe(f.companyId);

      expect(report.snapshot?.products.map((p) => p.productId)).toEqual([
        f.productId,
      ]);

      expect(report.snapshot?.batches.map((batch) => batch.batchId)).toEqual([
        f.batchId,
      ]);

      expect(
        report.snapshot?.positions.map((p) => p.positionId).sort(),
      ).toEqual([f.positionId, f.custodyId].sort());

      expect(report.snapshot?.warehouses).toEqual([
        {
          warehouseId: f.warehouseId,
          branchId: f.branchId,
          storageLocationIds: [f.locationId],
        },
      ]);
      const serialized = JSON.stringify(report);
      for (const foreignId of Object.values(foreign)) {
        expect(serialized).not.toContain(foreignId);
      }
    }
  });

  it('PG-06: PostgreSQL rejects writes inside the diagnostic', async () => {
    const f = await physicalFixture();
    const before = await persistedState(f.companyId);

    const resolver = new InventoryAuthorityResolver();
    const original = new InventoryAuthorityResolver();

    jest
      .spyOn(resolver, 'resolve')
      .mockImplementation(async (tx, companyId) => {
        const [settings] = await tx.$queryRaw<
          { readOnly: string; isolation: string }[]
        >`
          SELECT current_setting('transaction_read_only')
                   AS "readOnly",
                 current_setting('transaction_isolation')
                   AS isolation
        `;

        expect(settings.readOnly).toBe('on');
        expect(settings.isolation).toBe('repeatable read');

        const authority = await original.resolve(tx, companyId);

        // The runtime role has UPDATE privileges, so this
        // must fail because of the read-only transaction.
        await tx.$executeRaw`
          UPDATE "Product"
          SET stock = stock + 1
          WHERE id = ${f.productId}
            AND "companyId" = ${companyId}
        `;

        return authority;
      });

    const service = new InventoryLocationReadinessService(resolver);

    await expect(service.diagnose(db, f.companyId)).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '25006' },
    });

    expect(await persistedState(f.companyId)).toEqual(before);
  });

  it('PG-07: keeps a consistent snapshot across a concurrent committed write', async () => {
    const f = await physicalFixture();

    const resolver = new InventoryAuthorityResolver();
    const original = new InventoryAuthorityResolver();

    jest
      .spyOn(resolver, 'resolve')
      .mockImplementation(async (tx, companyId) => {
        const authority = await original.resolve(tx, companyId);

        // The diagnostic snapshot already exists.
        // Commit a physical mutation on another connection.
        await apply(other, {
          companyId: f.companyId,
          actorId: f.actorId,
          origin: origin('OUT'),
          operation: {
            kind: 'DEFINITIVE_OUT',
            debits: [
              {
                sourceId: f.positionId,
                quantity: 1,
              },
            ],
          },
        });

        return authority;
      });

    const service = new InventoryLocationReadinessService(resolver);

    const historical = await service.diagnose(db, f.companyId);

    expect(historical.status).toBe('REVIEW');

    expect(historical.snapshot?.products[0].projectedStock).toBe(100);

    expect(historical.snapshot?.products[0].physicalOwned).toBe('100');

    expect(historical.snapshot?.batches[0].physicalAvailable).toBe('80');

    const fresh = await readiness.diagnose(db, f.companyId);

    expect(fresh.status).toBe('REVIEW');

    expect(fresh.snapshot?.products[0].projectedStock).toBe(99);

    expect(fresh.snapshot?.products[0].physicalOwned).toBe('99');

    expect(fresh.snapshot?.batches[0].physicalAvailable).toBe('79');
  });

  it('PG-08: preserves persisted quantities, revisions and effects', async () => {
    const f = await physicalFixture();

    const before = await persistedState(f.companyId);

    expect(before.effects).toHaveLength(2);
    expect(before.lines).toHaveLength(3);

    const report = await readiness.diagnose(db, f.companyId);

    expect(report.status).toBe('REVIEW');
    expect(report.activationAuthorized).toBe(false);

    const after = await persistedState(f.companyId);

    expect(after).toEqual(before);
  });

  it('PG-09: PostgreSQL still rejects localized positions', async () => {
    const f = await physicalFixture();

    const before = await persistedState(f.companyId);

    const rejected = await db.$executeRaw`
        INSERT INTO "InventoryPosition" (
          id,
          "companyId",
          "productId",
          "warehouseId",
          "storageLocationId",
          state,
          quantity,
          revision,
          "updatedAt"
        ) VALUES (
          ${randomUUID()},
          ${f.companyId},
          ${f.productId},
          ${f.warehouseId},
          ${f.locationId},
          'AVAILABLE',
          1,
          0,
          CURRENT_TIMESTAMP
        )
      `.catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(rejected).toMatchObject({
      code: 'P2010',
      meta: { code: '23514' },
    });
    if (!(rejected instanceof Prisma.PrismaClientKnownRequestError)) {
      throw new Error('Expected PostgreSQL to reject the localized position');
    }
    expect(rejected.message).toContain(
      'InventoryPosition_location_activation_check',
    );

    const [barrier] = await db.$queryRaw<{ validated: boolean }[]>`
      SELECT convalidated AS validated
      FROM pg_constraint
      WHERE conrelid =
        'public."InventoryPosition"'::regclass
      AND conname =
        'InventoryPosition_location_activation_check'
    `;

    expect(barrier.validated).toBe(true);
    expect(
      await db.inventoryPosition.count({
        where: {
          OR: [
            { warehouseId: { not: null } },
            { storageLocationId: { not: null } },
          ],
        },
      }),
    ).toBe(0);

    expect(await persistedState(f.companyId)).toEqual(before);
  });
});
