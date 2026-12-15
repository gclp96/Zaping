import { randomUUID } from 'node:crypto';
import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';

import { type InventoryPosition, PrismaClient } from '@prisma/client';

import { PrismaService } from '../src/prisma/prisma.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { CompanySequenceAllocatorService } from '../src/company-sequences/company-sequence-allocator.service';
import { SalesFolioService } from '../src/sales/sales-folio.service';

import { replaceBranchAccessInTransaction } from '../src/branch-access/branch-access.service';

import { InventoryAuthorityTransactionService } from '../src/inventory/physical/inventory-authority-transaction.service';
import { InventoryCompatibilityHistoryService } from '../src/inventory/physical/inventory-compatibility-history.service';
import { InventoryCompatibilityProjectionService } from '../src/inventory/physical/inventory-compatibility-projection.service';
import { ManualPhysicalInventoryService } from '../src/inventory/physical/manual-physical-inventory.service';
import { PhysicalInventoryRepository } from '../src/inventory/physical/physical-inventory.repository';
import { PhysicalInventoryService } from '../src/inventory/physical/physical-inventory.service';
import { SalesPhysicalIntegrationService } from '../src/inventory/physical/sales-physical-integration.service';
import { SalesPhysicalSourceResolver } from '../src/inventory/physical/sales-physical-source-resolver';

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

const enabled = process.env.RUN_INV_V2_09_POSTGRES === '1';
const describePg = enabled ? describe : describe.skip;

describePg('INV-V2-09 localized inventory outbound', () => {
  jest.setTimeout(30000);

  let db: PrismaClient;
  beforeAll(async () => {
    const raw = process.env.INV_V2_09_DATABASE_URL;
    const containerId = process.env.INV_V2_09_CONTAINER_ID;
    const runId = process.env.INV_V2_09_RUN_ID;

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
      url.pathname !== '/zaping_inv_v2_09_test' ||
      url.username !== 'zaping_inv_v2_09' ||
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
      metadata.Name !== `/zaping-inv-v2-09-${runId}` ||
      !metadata.State.Running ||
      !metadata.HostConfig.AutoRemove ||
      metadata.Config.Labels['zaping.ticket'] !== 'INV-V2-09' ||
      metadata.Config.Labels['zaping.test.run'] !== runId ||
      !metadata.Config.Env.includes('POSTGRES_DB=zaping_inv_v2_09_test') ||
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

    expect(identity.database).toBe('zaping_inv_v2_09_test');
    expect(identity.role).toBe('zaping_inv_v2_09');
    expect(identity.port).toBe(5432);
    expect(identity.superuser).toBe(false);
    expect(identity.canCreateDb).toBe(false);
    expect(identity.canCreateRole).toBe(false);
    expect(identity.replication).toBe(false);
    expect(identity.canUpdateProduct).toBe(true);
    expect(identity.marker).toBe(runId);
    expect(identity.version).toBeGreaterThanOrEqual(160000);
    expect(identity.version).toBeLessThan(170000);

    const phase = process.env.INV_V2_09_PHASE;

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

  afterAll(async () => {
    await db?.$disconnect();
  });

  function services(
    client: PrismaService = db as PrismaService,
    history = new InventoryCompatibilityHistoryService(),
    mode: 'PHYSICAL' | 'LEGACY' = 'PHYSICAL',
  ) {
    const repository = new PhysicalInventoryRepository();

    const physical = new PhysicalInventoryService(repository);

    const projections = new InventoryCompatibilityProjectionService();

    // Pin only the authority selector.
    // The transaction owner and shared fence are real.
    const authority = new InventoryAuthorityTransactionService(
      client,
      {
        resolve: () => Promise.resolve(mode),
      },
      {
        identity: () => ({
          protocol: 'inventory-authority-v1',
          build: 'inv-v2-09-fixture',
          environment: 'isolated-test',
        }),
      },
    );

    const manual = new ManualPhysicalInventoryService(
      physical,
      projections,
      history,
    );

    return {
      physical,
      authority,
      inventory: new InventoryService(client, authority, manual),
      sales: new SalesPhysicalIntegrationService(
        client,
        new SalesFolioService(new CompanySequenceAllocatorService()),
        new SalesPhysicalSourceResolver(repository),
        physical,
        projections,
        history,
        authority,
      ),
    };
  }

  async function fixture(seed = true) {
    const companyId = randomUUID();
    const actorId = randomUUID();
    const productId = randomUUID();

    await db.company.create({
      data: {
        id: companyId,
        name: 'INV-V2-09 fixture',
        rfc: companyId,
        timezone: 'America/Hermosillo',
      },
    });

    const actor = await db.user.create({
      data: {
        id: actorId,
        companyId,
        firstName: 'Isolated',
        lastName: 'Outbound',
        email: `${actorId}@example.invalid`,
        passwordHash: 'NOT-A-CREDENTIAL',
        role: 'ADMIN',
      },
    });

    const primary = await db.branch.create({
      data: {
        companyId,
        code: 'A',
        name: 'Primary',
      },
    });

    const secondary = await db.branch.create({
      data: {
        companyId,
        code: 'B',
        name: 'Secondary',
      },
    });

    const warehouse = await db.warehouse.create({
      data: {
        companyId,
        branchId: secondary.id,
        code: 'WH-A',
        name: 'Warehouse A',
      },
    });

    const locationA = await db.storageLocation.create({
      data: {
        companyId,
        warehouseId: warehouse.id,
        code: 'BIN-A',
        name: 'Bin A',
      },
    });

    const locationB = await db.storageLocation.create({
      data: {
        companyId,
        warehouseId: warehouse.id,
        code: 'BIN-B',
        name: 'Bin B',
      },
    });

    async function grant(version: number, operate: boolean) {
      return db.$transaction(
        (tx) =>
          replaceBranchAccessInTransaction(tx, actor, actorId, {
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
        {
          isolationLevel: 'ReadCommitted',
        },
      );
    }

    await grant(actor.branchAccessVersion, true);

    const product = await db.product.create({
      data: {
        id: productId,
        companyId,
        sku: productId,
        name: 'Quantity material',
        inventoryTracking: 'QUANTITY',
        lotTracking: 'REQUIRED',
        stock: seed ? 48 : 0,
        cost: 7,
        price: 15,
      },
    });

    const customer = await db.customer.create({
      data: {
        companyId,
        name: 'Isolated customer',
      },
    });

    const positions: InventoryPosition[] = [];

    if (seed) {
      for (const [index, location] of [locationA, locationB].entries()) {
        const batch = await db.inventoryBatch.create({
          data: {
            companyId,
            productId,
            lotNumber: `LOT-${index + 1}`,
            initialQuantity: 24,
            availableQuantity: 24,
            unitCost: 7,
            expirationDate: new Date(Date.now() + 365 * 86400000),
          },
        });

        const position = await db.inventoryPosition.create({
          data: {
            companyId,
            productId,
            inventoryBatchId: batch.id,
            warehouseId: warehouse.id,
            storageLocationId: location.id,
            state: 'AVAILABLE',
            quantity: 24,
            revision: 1,
          },
        });

        positions.push(position);
      }
    }

    const sources = positions.map((position, index) => ({
      positionId: position.id,
      quantity: index === 0 ? 6 : 4,
      expectedRevision: position.revision,
    }));

    const manualInput = {
      companyId,
      actorId,
      warehouseId: warehouse.id,
      key: randomUUID(),
      reason: 'Isolated outbound',
      sources,
    };

    const saleInput = {
      warehouseId: warehouse.id,
      allocations: [
        {
          productId,
          sources,
        },
      ],
    };

    async function createSale(quantity = 10) {
      return db.sale.create({
        data: {
          companyId,
          customerId: customer.id,
          folio: randomUUID(),
          status: 'DRAFT',
          subtotal: quantity * 15,
          iva: 0,
          total: quantity * 15,
          items: {
            create: [
              {
                productId,
                quantity,
                price: 15,
                subtotal: quantity * 15,
              },
            ],
          },
        },
      });
    }

    async function createQuote(quantity = 10) {
      return db.quote.create({
        data: {
          companyId,
          customerId: customer.id,
          folio: randomUUID(),
          status: 'CONFIRMED',
          subtotal: quantity * 15,
          iva: 0,
          total: quantity * 15,
          items: {
            create: [
              {
                productId,
                quantity,
                price: 15,
                subtotal: quantity * 15,
              },
            ],
          },
        },
      });
    }

    return {
      companyId,
      actorId,
      product,
      productId,
      warehouse,
      positions,
      manualInput,
      saleInput,
      createSale,
      createQuote,
      grant,
      grantVersion: actor.branchAccessVersion + 1,
    };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function snapshot(f: Fixture) {
    const where = {
      companyId: f.companyId,
    };

    return {
      stock: (
        await db.product.findUniqueOrThrow({
          where: { id: f.productId },
        })
      ).stock,

      positions: await db.inventoryPosition.findMany({
        where,
        orderBy: { id: 'asc' },
        select: {
          id: true,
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
      }),

      batches: await db.inventoryBatch.findMany({
        where,
        orderBy: { id: 'asc' },
        select: {
          id: true,
          availableQuantity: true,
        },
      }),

      effects: await db.inventoryPhysicalEffect.count({
        where,
      }),

      lines: await db.inventoryPhysicalEffectLine.count({
        where,
      }),

      movements: await db.inventoryMovement.count({
        where,
      }),

      claims: await db.idempotencyRecord.count({
        where,
      }),

      sales: await db.sale.findMany({
        where,
        orderBy: { id: 'asc' },
        select: {
          id: true,
          status: true,
          quoteId: true,
        },
      }),

      quotes: await db.quote.findMany({
        where,
        orderBy: { id: 'asc' },
        select: {
          id: true,
          status: true,
          convertedToSale: true,
        },
      }),

      sequences: await db.companySequence.findMany({
        where,
        orderBy: { key: 'asc' },
      }),
    };
  }

  async function assertDebit(f: Fixture, originType: string, originId: string) {
    const state = await snapshot(f);

    expect(state.stock).toBe(38);
    expect(state.effects).toBe(1);
    expect(state.lines).toBe(2);
    expect(state.movements).toBe(2);

    const effects = await db.inventoryPhysicalEffect.findMany({
      where: {
        companyId: f.companyId,
        originType,
        originId,
      },
      include: {
        lines: true,
      },
    });

    expect(effects).toHaveLength(1);

    const effect = effects[0];

    expect(effect.actorId).toBe(f.actorId);
    expect(effect.kind).toBe('DEFINITIVE_OUT');
    expect(effect.requestHash).toMatch(/^[0-9a-f]{64}$/);

    for (const source of f.manualInput.sources) {
      const position = state.positions.find((p) => p.id === source.positionId);

      const original = f.positions.find((p) => p.id === source.positionId);

      expect(position).toMatchObject({
        warehouseId: f.warehouse.id,
        inventoryBatchId: original?.inventoryBatchId,
        storageLocationId: original?.storageLocationId,
        quantity: 24 - source.quantity,
        revision: 2,
        state: 'AVAILABLE',
      });

      expect(
        effect.lines.find((line) => line.positionId === source.positionId),
      ).toMatchObject({
        delta: -source.quantity,
        quantityBefore: 24,
        quantityAfter: 24 - source.quantity,
        revisionBefore: 1,
        revisionAfter: 2,
      });

      expect(
        state.batches.find((batch) => batch.id === original?.inventoryBatchId)
          ?.availableQuantity,
      ).toBe(24 - source.quantity);
    }

    const movements = await db.inventoryMovement.findMany({
      where: {
        companyId: f.companyId,
      },
    });

    expect(movements.reduce((total, item) => total + item.quantity, 0)).toBe(
      10,
    );

    expect(
      movements.every(
        (item) =>
          item.movementType === 'OUT' &&
          item.createdBy === f.actorId &&
          item.batchId !== null,
      ),
    ).toBe(true);

    expect(movements.map((item) => item.balance)).toContain(38);
  }

  it('PG-01: active barrier rejects localized stock', async () => {
    const f = await fixture(false);

    await expect(
      db.$executeRaw`
        INSERT INTO "InventoryPosition" (
          "id", "companyId", "productId",
          "warehouseId", "state",
          "quantity", "revision", "updatedAt"
        ) VALUES (
          ${randomUUID()},
          ${f.companyId},
          ${f.productId},
          ${f.warehouse.id},
          'AVAILABLE', 10, 1, now()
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

    await expect(
      services().inventory.createLocalizedPhysicalOutbound({
        ...f.manualInput,
        sources: [
          {
            positionId: randomUUID(),
            quantity: 1,
            expectedRevision: 1,
          },
        ],
      }),
    ).rejects.toThrow();

    const state = await snapshot(f);

    expect(state.stock).toBe(0);
    expect(state.positions).toHaveLength(0);
    expect(state.effects).toBe(0);
    expect(state.claims).toBe(0);
    expect(state.movements).toBe(0);
  });

  it('PG-02: localized manual OUT persists exact physical evidence', async () => {
    const f = await fixture();

    const result = await services().inventory.createLocalizedPhysicalOutbound(
      f.manualInput,
    );

    expect(result.replay).toBe(false);

    const claim = await db.idempotencyRecord.findFirstOrThrow({
      where: {
        companyId: f.companyId,
        key: f.manualInput.key,
      },
    });

    expect(claim.resourceId).toBe(result.effect.id);

    expect(claim.id).toBe(result.effect.originId);

    await assertDebit(f, 'INVENTORY_MANUAL_PHYSICAL_MUTATION', claim.id);

    expect((await snapshot(f)).claims).toBe(1);
  });

  it('PG-03: localized sale allocates multiple lots', async () => {
    const f = await fixture();
    const sale = await f.createSale();

    const result = await services().sales.approveLocalized(
      f.companyId,
      f.actorId,
      sale.id,
      f.saleInput,
    );

    expect(result.id).toBe(sale.id);
    expect(result.status).toBe('CONFIRMED');

    await assertDebit(f, 'SALE', sale.id);

    const movements = await db.inventoryMovement.findMany({
      where: {
        companyId: f.companyId,
      },
    });

    expect(
      movements.every(
        (item) => item.referenceType === 'SALE' && item.referenceId === sale.id,
      ),
    ).toBe(true);
  });

  it('PG-04: quote conversion commits sale and inventory together', async () => {
    const f = await fixture();
    const quote = await f.createQuote();

    const result = await services().sales.createFromQuoteLocalized(
      f.companyId,
      f.actorId,
      quote.id,
      f.saleInput,
    );

    expect(result.status).toBe('CONFIRMED');
    expect(result.quoteId).toBe(quote.id);

    expect(
      (
        await db.quote.findUniqueOrThrow({
          where: { id: quote.id },
        })
      ).convertedToSale,
    ).toBe(true);

    await assertDebit(f, 'SALE', result.id);

    const committed = await snapshot(f);

    const replay = await services().sales.createFromQuoteLocalized(
      f.companyId,
      f.actorId,
      quote.id,
      f.saleInput,
    );

    expect(replay.id).toBe(result.id);

    expect(await snapshot(f)).toEqual(committed);
  });

  it('PG-05: replay preserves historical revisions and avoids duplicate writes', async () => {
    const f = await fixture();

    const inventory = services().inventory;

    const first = await inventory.createLocalizedPhysicalOutbound(
      f.manualInput,
    );

    // A second legitimate physical operation
    // changes the current position revision.
    await inventory.createLocalizedPhysicalOutbound({
      ...f.manualInput,
      key: randomUUID(),
      sources: [
        {
          positionId: f.positions[0].id,
          quantity: 1,
          expectedRevision: 2,
        },
      ],
    });

    const committed = await snapshot(f);

    const replay = await inventory.createLocalizedPhysicalOutbound(
      f.manualInput,
    );

    expect(replay.replay).toBe(true);
    expect(replay.effect.id).toBe(first.effect.id);
    expect(replay.projectionDeltas).toEqual([]);

    expect(replay.effect.lines.every((line) => line.revisionBefore === 1)).toBe(
      true,
    );

    expect(await snapshot(f)).toEqual(committed);
  });

  it('PG-06: insufficient stock rolls back the complete manual operation', async () => {
    const f = await fixture();
    const before = await snapshot(f);

    await expect(
      services().inventory.createLocalizedPhysicalOutbound({
        ...f.manualInput,
        sources: [
          f.manualInput.sources[0],
          {
            ...f.manualInput.sources[1],
            quantity: 25,
          },
        ],
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'INSUFFICIENT_PHYSICAL_AVAILABILITY',
      },
    });

    expect(await snapshot(f)).toEqual(before);
  });

  it('PG-07: stale revision rejects a localized sale atomically', async () => {
    const f = await fixture();
    const sale = await f.createSale();

    const before = await snapshot(f);

    await expect(
      services().sales.approveLocalized(f.companyId, f.actorId, sale.id, {
        warehouseId: f.warehouse.id,
        allocations: [
          {
            productId: f.productId,
            sources: [
              f.manualInput.sources[0],
              {
                ...f.manualInput.sources[1],
                expectedRevision: 0,
              },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'STALE_INVENTORY_REVISION',
    });

    expect(await snapshot(f)).toEqual(before);
  });

  async function raceManual(f: Fixture, sameKey: boolean) {
    const history = new InventoryCompatibilityHistoryService();

    const originalHistory = new InventoryCompatibilityHistoryService();

    let signal!: (pid: number) => void;
    let release!: () => void;

    const held = new Promise<number>((resolve) => {
      signal = resolve;
    });

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    // Execute the real history writer before holding
    // the first transaction open.
    jest.spyOn(history, 'write').mockImplementation(async (...args) => {
      await originalHistory.write(...args);

      const tx = args[0];

      const [row] = await tx.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;

      signal(row.pid);

      await gate;
    });

    const first = services(
      db as PrismaService,
      history,
    ).inventory.createLocalizedPhysicalOutbound(f.manualInput);

    const firstDone = Promise.allSettled([first]);

    let secondDone: typeof firstDone | null = null;

    try {
      const blockingPid = await Promise.race([
        held,
        firstDone.then(() => {
          throw new Error(
            'First transaction completed before reaching lock gate',
          );
        }),
      ]);

      const second = services().inventory.createLocalizedPhysicalOutbound({
        ...f.manualInput,
        key: sameKey ? f.manualInput.key : randomUUID(),
      });

      secondDone = Promise.allSettled([second]);

      let blocked = false;

      const deadline = Date.now() + 5000;

      while (Date.now() < deadline) {
        const [row] = await db.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (
            SELECT 1
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND pid <> pg_backend_pid()
              AND ${blockingPid}::integer =
                ANY(pg_blocking_pids(pid))
          ) AS blocked
        `;

        if (row.blocked) {
          blocked = true;
          break;
        }

        await new Promise<void>((resolve) => setTimeout(resolve, 20));
      }

      expect(blocked).toBe(true);
    } finally {
      release();

      await firstDone;

      if (secondDone !== null) {
        await secondDone;
      }
    }

    if (secondDone === null) {
      throw new Error('Second transaction missing');
    }

    const [a] = await firstDone;
    const [b] = await secondDone;

    return { a, b };
  }

  it('PG-08: competing transactions serialize on physical stock', async () => {
    const f = await fixture();

    const { a, b } = await raceManual(f, false);

    expect(a.status).toBe('fulfilled');
    expect(b.status).toBe('rejected');

    if (a.status !== 'fulfilled' || b.status !== 'rejected') {
      throw new Error('Unexpected concurrency outcome');
    }

    expect(b.reason).toMatchObject({
      response: {
        code: 'STALE_INVENTORY_REVISION',
      },
    });

    await assertDebit(
      f,
      'INVENTORY_MANUAL_PHYSICAL_MUTATION',
      a.value.effect.originId,
    );

    expect((await snapshot(f)).claims).toBe(1);
  });

  it('PG-09: concurrent identical keys commit once and replay once', async () => {
    const f = await fixture();

    const { a, b } = await raceManual(f, true);

    expect(a.status).toBe('fulfilled');
    expect(b.status).toBe('fulfilled');

    if (a.status !== 'fulfilled' || b.status !== 'fulfilled') {
      throw new Error('Concurrent idempotent request failed');
    }

    expect(a.value.replay).toBe(false);
    expect(b.value.replay).toBe(true);

    expect(b.value.effect.id).toBe(a.value.effect.id);

    expect(b.value.projectionDeltas).toEqual([]);

    await assertDebit(
      f,
      'INVENTORY_MANUAL_PHYSICAL_MUTATION',
      a.value.effect.originId,
    );

    const committed = await snapshot(f);

    expect(committed.claims).toBe(1);

    await expect(
      services().inventory.createLocalizedPhysicalOutbound({
        ...f.manualInput,
        reason: 'Changed business intent',
      }),
    ).rejects.toThrow();

    expect(await snapshot(f)).toEqual(committed);
  });

  it('PG-10: history failure rolls back manual and quote operations', async () => {
    const f = await fixture();

    const history = new InventoryCompatibilityHistoryService();

    const originalHistory = new InventoryCompatibilityHistoryService();

    const manualFailure = jest
      .spyOn(history, 'write')
      .mockImplementation(async (...args) => {
        await originalHistory.write(...args);

        throw new Error('PG-10 injected manual history failure');
      });

    const beforeManual = await snapshot(f);

    await expect(
      services(
        db as PrismaService,
        history,
      ).inventory.createLocalizedPhysicalOutbound(f.manualInput),
    ).rejects.toThrow('PG-10 injected manual history failure');

    expect(await snapshot(f)).toEqual(beforeManual);

    manualFailure.mockRestore();

    const quote = await f.createQuote();

    const beforeQuote = await snapshot(f);

    let saleHistoryWritten = false;

    const originalSaleHistory = new InventoryCompatibilityHistoryService();

    jest
      .spyOn(history, 'writeLocalizedSale')
      .mockImplementation(async (...args) => {
        await originalSaleHistory.writeLocalizedSale(...args);
        saleHistoryWritten = true;

        throw new Error('PG-10 injected sale history failure');
      });

    await expect(
      services(db as PrismaService, history).sales.createFromQuoteLocalized(
        f.companyId,
        f.actorId,
        quote.id,
        f.saleInput,
      ),
    ).rejects.toMatchObject({
      code: 'INVENTORY_PHYSICAL_PERSISTENCE_ERROR',
    });

    expect(saleHistoryWritten).toBe(true);

    expect(await snapshot(f)).toEqual(beforeQuote);

    expect(
      await db.sale.count({
        where: {
          companyId: f.companyId,
          quoteId: quote.id,
        },
      }),
    ).toBe(0);
  });

  it('PG-11: tenant isolation and revoked branch permissions prevent writes and replay', async () => {
    const f = await fixture();
    const foreign = await fixture();

    const before = await snapshot(f);
    const beforeForeign = await snapshot(foreign);

    await expect(
      services().inventory.createLocalizedPhysicalOutbound({
        ...f.manualInput,
        sources: foreign.manualInput.sources,
      }),
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(await snapshot(f)).toEqual(before);

    expect(await snapshot(foreign)).toEqual(beforeForeign);

    const sale = await f.createSale();

    await services().sales.approveLocalized(
      f.companyId,
      f.actorId,
      sale.id,
      f.saleInput,
    );

    const nextManual = {
      ...f.manualInput,
      key: randomUUID(),
      sources: [
        {
          positionId: f.positions[0].id,
          quantity: 1,
          expectedRevision: 2,
        },
      ],
    };

    await services().inventory.createLocalizedPhysicalOutbound(nextManual);

    await f.grant(f.grantVersion, false);

    const committed = await snapshot(f);

    await expect(
      services().sales.approveLocalized(
        f.companyId,
        f.actorId,
        sale.id,
        f.saleInput,
      ),
    ).rejects.toMatchObject({
      status: 403,
    });

    await expect(
      services().inventory.createLocalizedPhysicalOutbound(nextManual),
    ).rejects.toMatchObject({
      status: 403,
    });

    await expect(
      services().inventory.createLocalizedPhysicalOutbound({
        ...nextManual,
        key: randomUUID(),
        sources: [
          {
            ...nextManual.sources[0],
            expectedRevision: 3,
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(await snapshot(f)).toEqual(committed);

    expect(await snapshot(foreign)).toEqual(beforeForeign);
  });

  it('PG-12: legacy paths cannot consume localized positions and preserve V1 behavior', async () => {
    const f = await fixture();

    const inventory = services().inventory;

    const before = await snapshot(f);

    expect(
      await inventory.findPhysicalPositions(f.companyId, f.productId),
    ).toEqual([]);

    await expect(
      inventory.createPhysicalMovement({
        companyId: f.companyId,
        actorId: f.actorId,
        key: randomUUID(),
        reason: 'Unsupported legacy debit',
        operation: {
          kind: 'OUT',
          sources: f.manualInput.sources,
        },
      }),
    ).rejects.toThrow();

    await expect(
      inventory.createPhysicalMovement({
        companyId: f.companyId,
        actorId: f.actorId,
        key: randomUUID(),
        reason: 'Unsupported localized count',
        operation: {
          kind: 'COUNT_CORRECTION',
          positionId: f.positions[0].id,
          countedQuantity: 10,
          expectedRevision: 1,
        },
      }),
    ).rejects.toThrow();

    await expect(
      services(
        db as PrismaService,
        new InventoryCompatibilityHistoryService(),
        'LEGACY',
      ).inventory.createLocalizedPhysicalOutbound(f.manualInput),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_AUTHORITY_REQUIRED',
    });

    expect(await snapshot(f)).toEqual(before);

    const localized = await inventory.createLocalizedPhysicalOutbound(
      f.manualInput,
    );

    expect(localized.replay).toBe(false);

    const after = await snapshot(f);

    // Identity must not change during supported debits.
    const identity = (position: Fixture['positions'][number]) => ({
      id: position.id,
      companyId: position.companyId,
      productId: position.productId,
      inventoryBatchId: position.inventoryBatchId,
      warehouseId: position.warehouseId,
      storageLocationId: position.storageLocationId,
      expirationDate: position.expirationDate,
      state: position.state,
      contextType: position.contextType,
      contextId: position.contextId,
    });

    const persisted = await db.inventoryPosition.findMany({
      where: { companyId: f.companyId },
      orderBy: { id: 'asc' },
    });

    expect(persisted.map(identity)).toEqual(
      [...f.positions].sort((a, b) => a.id.localeCompare(b.id)).map(identity),
    );

    // A V2 claim must never replay through V1.
    await expect(
      inventory.createPhysicalMovement({
        companyId: f.companyId,
        actorId: f.actorId,
        key: f.manualInput.key,
        reason: f.manualInput.reason,
        operation: {
          kind: 'OUT',
          sources: f.manualInput.sources,
        },
      }),
    ).rejects.toThrow();

    expect(await snapshot(f)).toEqual(after);

    // Preserve a normal unlocalized V1 lifecycle.
    const legacyProduct = await db.product.create({
      data: {
        companyId: f.companyId,
        sku: randomUUID(),
        name: 'Legacy quantity fixture',
        inventoryTracking: 'QUANTITY',
        lotTracking: 'NONE',
        stock: 0,
      },
    });

    const credit = await inventory.createPhysicalMovement({
      companyId: f.companyId,
      actorId: f.actorId,
      key: randomUUID(),
      operation: {
        kind: 'IN',
        productId: legacyProduct.id,
        batchId: null,
        quantity: 10,
      },
    });

    const legacyPosition = await db.inventoryPosition.findUniqueOrThrow({
      where: {
        id: credit.effect.lines[0].positionId,
      },
    });

    expect(legacyPosition.warehouseId).toBeNull();
    expect(legacyPosition.storageLocationId).toBeNull();

    expect(
      await inventory.findPhysicalPositions(f.companyId, legacyProduct.id),
    ).toEqual([
      expect.objectContaining({
        id: legacyPosition.id,
        quantity: 10,
      }),
    ]);

    const legacyInput = {
      companyId: f.companyId,
      actorId: f.actorId,
      key: randomUUID(),
      operation: {
        kind: 'OUT' as const,
        sources: [
          {
            positionId: legacyPosition.id,
            quantity: 3,
            expectedRevision: legacyPosition.revision,
          },
        ],
      },
    };

    const legacy = await inventory.createPhysicalMovement(legacyInput);

    const legacyReplay = await inventory.createPhysicalMovement(legacyInput);

    expect(legacyReplay.replay).toBe(true);

    expect(legacyReplay.effect.id).toBe(legacy.effect.id);

    expect(
      (
        await db.product.findUniqueOrThrow({
          where: { id: legacyProduct.id },
        })
      ).stock,
    ).toBe(7);
  });
});
