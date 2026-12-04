import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PrismaClient, UserRole } from '@prisma/client';
import { CompanySequenceAllocatorService } from '../src/company-sequences/company-sequence-allocator.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PurchasesFolioService } from '../src/purchases/purchases-folio.service';
import { PurchasesService } from '../src/purchases/purchases.service';

const enabled = process.env.RUN_PUR_ACTIVE_PG === '1';
const describePg = enabled ? describe : describe.skip;

const scenarios = [
  'inactive supplier',
  'inactive product',
  'mixed products',
  'missing supplier',
  'foreign supplier',
  'missing product',
  'foreign product',
] as const;

type Scenario = (typeof scenarios)[number];

describePg('PUR-ACTIVE-01 disposable PostgreSQL 16', () => {
  let db: PrismaClient;
  let service: PurchasesService;

  beforeAll(async () => {
    const raw = process.env.PUR_ACTIVE_PG_URL;
    const name = process.env.PUR_ACTIVE_CONTAINER;
    const token = process.env.PUR_ACTIVE_TOKEN;
    if (!raw || !name || !token || !/^[a-f0-9]{24}$/.test(token)) {
      throw new Error('Run through the isolated PUR-ACTIVE launcher');
    }
    const url = new URL(raw);
    const database = `qa_pur_active_${token}`;
    if (
      name !== `zaping-pur-active-${token}` ||
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      !/^\d+$/.test(url.port) ||
      ['5432', '5433', '5434', '5436'].includes(url.port) ||
      url.pathname !== `/${database}` ||
      url.username !== 'qa_pur_active' ||
      !url.password ||
      url.search ||
      url.hash ||
      process.env.DATABASE_URL !== raw
    ) {
      throw new Error('Unsafe PUR-ACTIVE database target');
    }
    const meta = JSON.parse(
      execFileSync('docker', ['inspect', '--format', '{{json .}}', name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ) as {
      Id: string;
      State: { Running: boolean };
      Config: { Labels: Record<string, string> };
      Mounts: { Type: string; Destination: string }[];
      HostConfig: { AutoRemove: boolean; Tmpfs: Record<string, string> };
      NetworkSettings: {
        Ports: Record<string, { HostIp: string; HostPort: string }[]>;
      };
    };
    expect(meta).toMatchObject({
      Id: process.env.PUR_ACTIVE_CONTAINER_ID,
      State: { Running: true },
      Config: { Labels: { 'zaping.pur-active': token } },
      HostConfig: { AutoRemove: true },
      NetworkSettings: {
        Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: url.port }] },
      },
    });
    expect(meta.HostConfig.Tmpfs['/var/lib/postgresql/data']).toBeTruthy();
    expect(
      meta.Mounts.every(
        (m) =>
          m.Type === 'tmpfs' && m.Destination === '/var/lib/postgresql/data',
      ),
    ).toBe(true);
    db = new PrismaClient({ datasources: { db: { url: raw } } });
    const [identity] = await db.$queryRaw<
      {
        database: string;
        role: string;
        marker: string;
        admin: boolean;
        version: number;
      }[]
    >`
      SELECT current_database() AS database, current_user AS role,
        shobj_description(d.oid, 'pg_database') AS marker,
        (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS admin,
        current_setting('server_version_num')::int AS version
      FROM pg_database d JOIN pg_roles r ON r.rolname=current_user
      WHERE d.datname=current_database()
    `;
    expect(identity).toMatchObject({
      database,
      role: 'qa_pur_active',
      marker: `PUR-ACTIVE-01:${token}`,
      admin: false,
    });
    expect(identity.version).toBeGreaterThanOrEqual(160000);
    expect(identity.version).toBeLessThan(170000);
    expect(await db.company.count()).toBe(0);
    service = new PurchasesService(
      db as PrismaService,
      new PurchasesFolioService(new CompanySequenceAllocatorService()),
    );
  }, 30000);

  afterAll(async () => {
    await db?.$disconnect();
  });

  async function fixture() {
    const company = await db.company.create({
      data: {
        name: 'PUR-ACTIVE QA',
        rfc: randomUUID(),
        timezone: 'America/Hermosillo',
      },
    });
    const foreign = await db.company.create({
      data: { name: 'Foreign QA', rfc: randomUUID() },
    });
    const supplier = (companyId: string, isActive: boolean) =>
      db.supplier.create({
        data: { companyId, name: randomUUID(), isActive },
      });
    const product = (companyId: string, isActive: boolean) =>
      db.product.create({
        data: {
          companyId,
          name: 'QA product',
          sku: randomUUID(),
          cost: 100,
          isActive,
        },
      });
    const activeSupplier = await supplier(company.id, true);
    const inactiveSupplier = await supplier(company.id, false);
    const foreignSupplier = await supplier(foreign.id, true);
    const activeProduct = await product(company.id, true);
    const inactiveProduct = await product(company.id, false);
    const foreignProduct = await product(foreign.id, true);
    const actor = await db.user.create({
      data: {
        companyId: company.id,
        email: `${randomUUID()}@example.invalid`,
        firstName: 'QA',
        lastName: 'Compras',
        passwordHash: 'not-a-login',
        role: UserRole.ADMIN,
      },
    });
    return {
      company,
      foreign,
      activeSupplier,
      inactiveSupplier,
      foreignSupplier,
      activeProduct,
      inactiveProduct,
      foreignProduct,
      actor,
    };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  function validRequest(f: Fixture) {
    return {
      supplierId: f.activeSupplier.id,
      costAdjustmentReason: 'PUR-ACTIVE test negotiated cost',
      items: [
        {
          productId: f.activeProduct.id,
          quantity: 2,
          unitCost: 120,
          discountPercent: 10,
        },
      ],
    };
  }

  function invalidRequest(f: Fixture, scenario: Scenario) {
    const dto = validRequest(f);
    switch (scenario) {
      case 'inactive supplier':
        dto.supplierId = f.inactiveSupplier.id;
        break;
      case 'missing supplier':
        dto.supplierId = randomUUID();
        break;
      case 'foreign supplier':
        dto.supplierId = f.foreignSupplier.id;
        break;
      case 'inactive product':
        dto.items[0].productId = f.inactiveProduct.id;
        break;
      case 'mixed products':
        dto.items.push({ ...dto.items[0], productId: f.inactiveProduct.id });
        break;
      case 'missing product':
        dto.items[0].productId = randomUUID();
        break;
      case 'foreign product':
        dto.items[0].productId = f.foreignProduct.id;
        break;
    }
    const error =
      scenario === 'inactive supplier'
        ? { status: 400, message: 'El proveedor está inactivo' }
        : scenario === 'inactive product' || scenario === 'mixed products'
          ? { status: 400, message: 'Uno o más productos están inactivos' }
          : scenario.endsWith('supplier')
            ? { status: 404, message: 'Proveedor no encontrado' }
            : {
                status: 404,
                message: `Producto ${dto.items[0].productId} no encontrado`,
              };
    return { dto, error };
  }

  async function snapshot(f: Fixture) {
    const where = { companyId: { in: [f.company.id, f.foreign.id] } };
    return {
      purchases: await db.purchase.findMany({
        where,
        orderBy: { id: 'asc' },
        include: { items: { orderBy: { id: 'asc' } } },
      }),
      audits: await db.purchaseCostAudit.findMany({
        where,
        orderBy: { id: 'asc' },
      }),
      sequences: await db.companySequence.findMany({
        where,
        orderBy: { id: 'asc' },
      }),
    };
  }

  it.each(scenarios)(
    'create rejects %s without persisted changes',
    async (scenario) => {
      const f = await fixture();
      const before = await snapshot(f);
      const { dto, error } = invalidRequest(f, scenario);
      await expect(
        service.create(f.company.id, dto, UserRole.ADMIN, false, f.actor),
      ).rejects.toMatchObject(error);
      expect(await snapshot(f)).toEqual(before);
    },
  );

  it.each(scenarios)(
    'update rejects %s and preserves the original draft',
    async (scenario) => {
      const f = await fixture();
      const draft = await service.create(
        f.company.id,
        validRequest(f),
        UserRole.ADMIN,
        false,
        f.actor,
      );
      const before = await snapshot(f);
      expect(before.purchases).toHaveLength(1);
      expect(before.audits).toHaveLength(1);
      const { dto, error } = invalidRequest(f, scenario);
      dto.items[0].unitCost = 140;
      await expect(
        service.update(
          f.company.id,
          draft.id,
          dto,
          UserRole.ADMIN,
          false,
          f.actor,
        ),
      ).rejects.toMatchObject(error);
      expect(await snapshot(f)).toEqual(before);
    },
  );

  it('creates and updates an active catalog draft with folio and cost audit', async () => {
    const f = await fixture();
    const dto = validRequest(f);
    const draft = await service.create(
      f.company.id,
      dto,
      UserRole.ADMIN,
      false,
      f.actor,
    );
    const before = await snapshot(f);
    expect(before.purchases).toHaveLength(1);
    expect(before.audits).toHaveLength(1);
    expect(draft.folio).toMatch(/^OC-\d{2}-\d{5}$/);
    expect(draft.items[0]).toMatchObject({
      quantity: 2,
      price: 108,
      subtotal: 216,
    });
    dto.items[0].unitCost = 140;
    dto.items[0].quantity = 3;
    await service.update(
      f.company.id,
      draft.id,
      dto,
      UserRole.ADMIN,
      false,
      f.actor,
    );
    const after = await snapshot(f);
    expect(after.purchases).toHaveLength(1);
    expect(after.purchases[0]).toMatchObject({
      id: draft.id,
      folio: draft.folio,
      status: 'DRAFT',
      subtotal: 378,
    });
    expect(after.purchases[0].items).toHaveLength(1);
    expect(after.purchases[0].items[0]).toMatchObject({
      quantity: 3,
      price: 126,
      subtotal: 378,
    });
    expect(after.audits).toHaveLength(2);
    expect(after.sequences).toEqual(before.sequences);
  });

  it('retains historical list and detail after catalogs become inactive', async () => {
    const f = await fixture();
    const draft = await service.create(
      f.company.id,
      validRequest(f),
      UserRole.ADMIN,
      false,
      f.actor,
    );
    await db.supplier.update({
      where: { id: f.activeSupplier.id },
      data: { isActive: false },
    });
    await db.product.update({
      where: { id: f.activeProduct.id },
      data: { isActive: false },
    });
    const before = await snapshot(f);
    const detail = await service.findOne(f.company.id, draft.id);
    const list = await service.findAll(f.company.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual(detail);
    expect(detail.supplier.isActive).toBe(false);
    expect(detail.items[0].product.isActive).toBe(false);
    expect(detail.receiptProgress.pendingUnits).toBe(2);
    await expect(service.findOne(f.foreign.id, draft.id)).rejects.toMatchObject(
      { status: 404 },
    );
    expect(await snapshot(f)).toEqual(before);
  });
});
