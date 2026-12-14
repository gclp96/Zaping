import { randomUUID } from 'node:crypto';
import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';
import { Prisma, PrismaClient } from '@prisma/client';
import { ForbiddenException } from '@nestjs/common';
import { replaceBranchAccessInTransaction } from '../src/branch-access/branch-access.service';
import { authorizeBranchInTransaction } from '../src/branch-access/transactional-branch-authorization';

const enabled = process.env.RUN_INV_V2_07_POSTGRES === '1';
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

suite('INV-V2-07 isolated PostgreSQL authorization', () => {
  jest.setTimeout(30000);

  let db: PrismaClient;
  let other: PrismaClient;

  beforeAll(async () => {
    const raw = process.env.INV_V2_07_DATABASE_URL;
    const containerId = process.env.INV_V2_07_CONTAINER_ID;
    const runId = process.env.INV_V2_07_RUN_ID;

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
      url.pathname !== '/zaping_inv_v2_07_test' ||
      url.username !== 'zaping_inv_v2_07' ||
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
      metadata.Name !== `/zaping-inv-v2-07-${runId}` ||
      !metadata.State.Running ||
      !metadata.HostConfig.AutoRemove ||
      metadata.Config.Labels['zaping.ticket'] !== 'INV-V2-07' ||
      metadata.Config.Labels['zaping.test.run'] !== runId ||
      !metadata.Config.Env.includes('POSTGRES_DB=zaping_inv_v2_07_test') ||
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

    expect(identity.database).toBe('zaping_inv_v2_07_test');
    expect(identity.role).toBe('zaping_inv_v2_07');
    expect(identity.port).toBe(5432);
    expect(identity.superuser).toBe(false);
    expect(identity.canCreateDb).toBe(false);
    expect(identity.canCreateRole).toBe(false);
    expect(identity.replication).toBe(false);
    expect(identity.canUpdateProduct).toBe(false);
    expect(identity.marker).toBe(runId);
    expect(identity.version).toBeGreaterThanOrEqual(160000);
    expect(identity.version).toBeLessThan(170000);

    expect(await db.company.count()).toBe(0);

    other = new PrismaClient({ datasourceUrl: raw });

    mutation = new PrismaClient({ datasourceUrl: raw });
    await Promise.all([other.$connect(), mutation.$connect()]);
  });

  afterAll(async () => {
    await Promise.all([
      mutation?.$disconnect(),
      other?.$disconnect(),
      db?.$disconnect(),
    ]);
  });

  let mutation: PrismaClient;
  const options = {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 3000,
    timeout: 15000,
  };
  const abort = new Error('intentional rollback');

  type Fixture = Awaited<ReturnType<typeof fixture>>;
  async function fixture() {
    const companyId = randomUUID();
    await db.company.create({
      data: { id: companyId, name: 'D3 fixture', rfc: companyId },
    });
    const primary = await db.branch.create({
      data: { companyId, code: 'A', name: 'Primary' },
    });
    const secondary = await db.branch.create({
      data: { companyId, code: 'B', name: 'Secondary' },
    });
    const warehouse = await db.warehouse.create({
      data: {
        companyId,
        branchId: secondary.id,
        code: 'WH',
        name: 'Warehouse',
      },
    });
    const location = await db.storageLocation.create({
      data: { companyId, warehouseId: warehouse.id, code: 'BIN', name: 'Bin' },
    });
    async function user(role: 'ADMIN' | 'MANAGER') {
      const id = randomUUID();
      return db.user.create({
        data: {
          id,
          companyId,
          firstName: 'D3',
          lastName: 'Fixture',
          role,
          email: id + '@example.invalid',
          passwordHash: 'NOT-A-CREDENTIAL',
        },
      });
    }
    const admin = await user('ADMIN');
    const actor = await user('MANAGER');
    const f = {
      companyId,
      admin,
      actor,
      primary,
      secondary,
      warehouse,
      location,
    };
    await db.$transaction((tx) => replace(tx, f, 0, true), options);
    return f;
  }

  function replace(
    tx: Prisma.TransactionClient,
    f: Fixture,
    version: number,
    operate: boolean,
  ) {
    return replaceBranchAccessInTransaction(tx, f.admin, f.actor.id, {
      version,
      primaryBranchId: f.primary.id,
      grants: [
        { branchId: f.primary.id, canRead: true, canOperate: true },
        { branchId: f.secondary.id, canRead: true, canOperate: operate },
      ],
    });
  }

  function authorize(tx: Prisma.TransactionClient, f: Fixture) {
    return authorizeBranchInTransaction(tx, {
      companyId: f.companyId,
      actorId: f.actor.id,
      allowedRoles: ['MANAGER'],
      targets: [{ kind: 'WAREHOUSE', id: f.warehouse.id, action: 'OPERATE' }],
    });
  }

  async function state(f: Fixture) {
    const user = await other.user.findUniqueOrThrow({
      where: { id: f.actor.id },
      select: {
        primaryBranchId: true,
        branchAccessVersion: true,
        isActive: true,
        role: true,
      },
    });
    const grants = await other.userBranchAccess.findMany({
      where: { companyId: f.companyId, userId: f.actor.id },
      orderBy: { branchId: 'asc' },
    });
    const audit = await other.userBranchAccessAudit.findMany({
      where: { companyId: f.companyId, userId: f.actor.id },
      orderBy: { revision: 'asc' },
    });
    return { user, grants, audit };
  }

  async function assertGrants(
    f: Fixture,
    revision: number,
    canOperate: boolean,
  ) {
    const { user, grants, audit } = await state(f);
    expect(user).toMatchObject({
      primaryBranchId: f.primary.id,
      branchAccessVersion: revision,
    });
    expect(grants).toHaveLength(2);
    expect(grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          branchId: f.primary.id,
          canRead: true,
          canOperate: true,
        }),
        expect.objectContaining({
          branchId: f.secondary.id,
          canRead: true,
          canOperate,
        }),
      ]),
    );
    expect(audit.map((entry) => entry.revision)).toEqual(
      Array.from({ length: revision }, (_, i) => i + 1),
    );
    expect(audit.at(-1)).toMatchObject({
      actorId: f.admin.id,
      after: {
        primaryBranchId: f.primary.id,
        grants: grants.map(({ branchId, canRead, canOperate }) => ({
          branchId,
          canRead,
          canOperate,
        })),
      },
    });
    if (revision === 2) {
      expect(audit[1].before).toEqual(audit[0].after);
    }
  }

  function gate() {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  }

  function transaction(
    client: PrismaClient,
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    hold = false,
    rollback = false,
  ) {
    const entered = gate();
    const finishedWork = gate();
    const release = gate();
    let pid = 0;
    const done = client.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      pid = row.pid;
      entered.open();
      await work(tx);
      finishedWork.open();
      if (hold) await release.promise;
      if (rollback) throw abort;
    }, options);
    // Install the rejection handler immediately, even if the test is observing locks.
    const outcome = done.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    async function reach(promise: Promise<void>) {
      await Promise.race([promise, done.then(() => undefined)]);
    }
    return {
      async pid() {
        await reach(entered.promise);
        return pid;
      },
      async ready() {
        await reach(finishedWork.promise);
      },
      done,
      outcome,
      release: release.open,
    };
  }

  async function assertBlocking(
    label: string,
    waiter: number,
    blocker: number,
  ) {
    const deadline = Date.now() + 5000;
    do {
      const [row] = await other.$queryRaw<
        { pid: number; blockers: number[] }[]
      >`SELECT pg_backend_pid() AS pid, pg_blocking_pids(${waiter}::int) AS blockers`;
      if (row.blockers.includes(blocker)) {
        expect(new Set([row.pid, waiter, blocker]).size).toBe(3);
        console.log(
          'BLOCK %s observer=%d waiter=%d blocker=%d',
          label,
          row.pid,
          waiter,
          blocker,
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    throw new Error(label + ': expected blocking pair was not observed');
  }

  async function race(
    label: string,
    first: (tx: Prisma.TransactionClient) => Promise<unknown>,
    second: (tx: Prisma.TransactionClient) => Promise<unknown>,
    expected: 'allow' | 'deny',
    rollback = false,
    authorizesFirst = false,
    whileBlocked?: () => Promise<void>,
  ) {
    const owner = transaction(
      authorizesFirst ? db : mutation,
      first,
      true,
      rollback,
    );
    let waiter: ReturnType<typeof transaction> | undefined;
    try {
      await owner.ready();
      waiter = transaction(authorizesFirst ? mutation : db, second);
      await assertBlocking(label, await waiter.pid(), await owner.pid());
      await whileBlocked?.();
      owner.release();
      if (rollback) await expect(owner.done).rejects.toBe(abort);
      else await owner.done;
      if (expected === 'deny')
        await expect(waiter.done).rejects.toBeInstanceOf(ForbiddenException);
      else await waiter.done;
    } finally {
      owner.release();
      await Promise.all([owner.outcome, waiter?.outcome]);
    }
  }

  it('PG-01: authorizes persisted branch, warehouse and bin', async () => {
    const f = await fixture();
    await db.$transaction(
      (tx) =>
        authorizeBranchInTransaction(tx, {
          companyId: f.companyId,
          actorId: f.actor.id,
          allowedRoles: ['MANAGER'],
          targets: [
            { kind: 'BRANCH', id: f.primary.id, action: 'READ' },
            { kind: 'WAREHOUSE', id: f.warehouse.id, action: 'OPERATE' },
            { kind: 'STORAGE_LOCATION', id: f.location.id, action: 'OPERATE' },
          ],
        }),
      options,
    );
    await assertGrants(f, 1, true);
  });

  it('PG-02: denies after a committed secondary OPERATE revocation', async () => {
    const f = await fixture();
    await mutation.$transaction((tx) => replace(tx, f, 1, false), options);
    await expect(
      db.$transaction((tx) => authorize(tx, f), options),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await assertGrants(f, 2, false);
  });

  it('PG-03: authorization blocks replacement until commit and rollback', async () => {
    for (const rollback of [false, true]) {
      const f = await fixture();
      await race(
        rollback ? 'PG-03/rollback' : 'PG-03/commit',
        (tx) => authorize(tx, f),
        (tx) => replace(tx, f, 1, false),
        'allow',
        rollback,
        true,
        () => assertGrants(f, 1, true),
      );
      await assertGrants(f, 2, false);
    }
  });

  it('PG-04: waiting authorization reads fresh secondary grants after commit', async () => {
    const f = await fixture();
    await race(
      'PG-04',
      (tx) => replace(tx, f, 1, false),
      (tx) => authorize(tx, f),
      'deny',
      false,
      false,
      () => assertGrants(f, 1, true),
    );
    await assertGrants(f, 2, false);
  });

  it('PG-05: replacement rollback preserves grants, revision and audit', async () => {
    const f = await fixture();
    const before = await state(f);
    await race(
      'PG-05',
      (tx) => replace(tx, f, 1, false),
      (tx) => authorize(tx, f),
      'allow',
      true,
    );
    expect(await state(f)).toEqual(before);
  });

  it('PG-06: deactivation waits for authorization; deactivation first denies', async () => {
    for (const authFirst of [true, false]) {
      const f = await fixture();
      const authorizeActor = (tx: Prisma.TransactionClient) => authorize(tx, f);
      const deactivate = (tx: Prisma.TransactionClient) =>
        tx.user.updateMany({
          where: { id: f.actor.id, companyId: f.companyId },
          data: { isActive: false },
        });
      await race(
        authFirst ? 'PG-06/auth-first' : 'PG-06/deactivate-first',
        authFirst ? authorizeActor : deactivate,
        authFirst ? deactivate : authorizeActor,
        authFirst ? 'allow' : 'deny',
        false,
        authFirst,
      );
      expect((await state(f)).user.isActive).toBe(false);
      await assertGrants(f, 1, true);
    }
  });

  it('PG-07: waiting authorization checks the persisted role after role change', async () => {
    const f = await fixture();
    await race(
      'PG-07',
      (tx) =>
        tx.user.updateMany({
          where: { id: f.actor.id, companyId: f.companyId },
          data: { role: 'SALES' },
        }),
      (tx) => authorize(tx, f),
      'deny',
    );
    expect((await state(f)).user.role).toBe('SALES');
    await assertGrants(f, 1, true);
  });

  async function coexist(first: Fixture, second: Fixture, label: string) {
    const a = transaction(db, (tx) => authorize(tx, first), true);
    let b: ReturnType<typeof transaction> | undefined;
    try {
      await a.ready();
      b = transaction(mutation, (tx) => authorize(tx, second), true);
      await b.ready();
      const left = await a.pid();
      const right = await b.pid();
      const [observed] = await other.$queryRaw<
        { pid: number; left: number[]; right: number[] }[]
      >`
        SELECT pg_backend_pid() AS pid, pg_blocking_pids(${left}::int) AS "left", pg_blocking_pids(${right}::int) AS "right"
      `;
      expect(new Set([left, right, observed.pid]).size).toBe(3);
      expect(observed).toMatchObject({ left: [], right: [] });
      console.log(
        'COEXIST %s observer=%d actors=%d,%d blockers=[]',
        label,
        observed.pid,
        left,
        right,
      );
      a.release();
      b.release();
      await Promise.all([a.done, b.done]);
    } finally {
      a.release();
      b?.release();
      await Promise.all([a.outcome, b?.outcome]);
    }
  }

  it('PG-08: overlapping authorizations on the same actor hold compatible locks', async () => {
    const f = await fixture();
    await coexist(f, f, 'PG-08');
  });

  it('PG-09: denies foreign actor and resource and permits an independent tenant', async () => {
    const a = await fixture();
    const b = await fixture();
    for (const [actorId, resourceId] of [
      [b.actor.id, a.warehouse.id],
      [a.actor.id, b.warehouse.id],
    ]) {
      await expect(
        db.$transaction(
          (tx) =>
            authorizeBranchInTransaction(tx, {
              companyId: a.companyId,
              actorId,
              allowedRoles: ['MANAGER'],
              targets: [
                { kind: 'WAREHOUSE', id: resourceId, action: 'OPERATE' },
              ],
            }),
          options,
        ),
      ).rejects.toMatchObject({
        message: 'Sucursal no autorizada',
        status: 403,
      });
    }
    const holder = transaction(
      db,
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "User" WHERE id = ${a.actor.id} AND "companyId" = ${a.companyId}
        FOR UPDATE
      `;
        expect(rows).toEqual([{ id: a.actor.id }]);
      },
      true,
    );
    let sameTenant: ReturnType<typeof transaction> | undefined;
    let independent: ReturnType<typeof transaction> | undefined;
    try {
      await holder.ready();
      const blocker = await holder.pid();
      sameTenant = transaction(mutation, (tx) => authorize(tx, a));
      const waiter = await sameTenant.pid();
      await assertBlocking('PG-09/before-B', waiter, blocker);

      independent = transaction(db, (tx) => authorize(tx, b));
      const companyBPid = await independent.pid();
      expect(new Set([blocker, waiter, companyBPid]).size).toBe(3);
      await independent.done;
      await assertBlocking('PG-09/after-B-commit', waiter, blocker);
      console.log(
        'COEXIST PG-09 B committed pid=%d while A waiter=%d remained blocked by pid=%d',
        companyBPid,
        waiter,
        blocker,
      );

      holder.release();
      await Promise.all([holder.done, sameTenant.done]);
    } finally {
      holder.release();
      await Promise.all([
        holder.outcome,
        sameTenant?.outcome,
        independent?.outcome,
      ]);
    }
  });

  it('PG-10: missing destination OPERATE denies the entire request', async () => {
    const f = await fixture();
    await mutation.$transaction((tx) => replace(tx, f, 1, false), options);
    const before = await state(f);
    await expect(
      db.$transaction(
        (tx) =>
          authorizeBranchInTransaction(tx, {
            companyId: f.companyId,
            actorId: f.actor.id,
            allowedRoles: ['MANAGER'],
            targets: [
              { kind: 'BRANCH', id: f.primary.id, action: 'OPERATE' },
              {
                kind: 'STORAGE_LOCATION',
                id: f.location.id,
                action: 'OPERATE',
              },
            ],
          }),
        options,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await state(f)).toEqual(before);
  });

  it('PG-11: successful authorization followed by rollback leaves no partial marker', async () => {
    const f = await fixture();
    const before = await state(f);
    await expect(
      db.$transaction(async (tx) => {
        await authorize(tx, f);
        await tx.branch.updateMany({
          where: { id: f.primary.id, companyId: f.companyId },
          data: { name: 'D3 marker' },
        });
        expect(
          (await tx.branch.findUniqueOrThrow({ where: { id: f.primary.id } }))
            .name,
        ).toBe('D3 marker');
        expect(
          (
            await other.branch.findUniqueOrThrow({
              where: { id: f.primary.id },
            })
          ).name,
        ).toBe(f.primary.name);
        throw abort;
      }, options),
    ).rejects.toBe(abort);
    expect(
      (await other.branch.findUniqueOrThrow({ where: { id: f.primary.id } }))
        .name,
    ).toBe(f.primary.name);
    expect(await state(f)).toEqual(before);
  });

  it('PG-12: a fresh authorization attempt after revocation is denied', async () => {
    const f = await fixture();
    await db.$transaction((tx) => authorize(tx, f), options);
    await mutation.$transaction((tx) => replace(tx, f, 1, false), options);
    await expect(
      db.$transaction((tx) => authorize(tx, f), options),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await assertGrants(f, 2, false);
  });

  it('PG-13: PostgreSQL rejects a valid localized position at the activation barrier', async () => {
    const f = await fixture();
    const id = randomUUID();
    await db.product.create({
      data: {
        id,
        companyId: f.companyId,
        sku: id,
        name: 'Barrier fixture',
        inventoryTracking: 'QUANTITY',
        lotTracking: 'OPTIONAL',
        stock: 0,
      },
    });
    const error: unknown = await db.$executeRaw`
      INSERT INTO "InventoryPosition" (id, "companyId", "productId", "warehouseId", "storageLocationId", state, quantity, revision, "updatedAt")
      VALUES (${randomUUID()}, ${f.companyId}, ${id}, ${f.warehouse.id}, ${f.location.id}, 'AVAILABLE', 1, 0, CURRENT_TIMESTAMP)
    `.catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      code: 'P2010',
      meta: { code: '23514' },
    });
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      throw new Error('Expected PostgreSQL to reject the localized position');
    }
    expect(error.message).toContain(
      'InventoryPosition_location_activation_check',
    );
    expect(
      await other.inventoryPosition.count({
        where: { companyId: f.companyId },
      }),
    ).toBe(0);
  });
});
