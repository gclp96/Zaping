import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import {
  authorizeBranchInTransaction,
  type TransactionalBranchAuthorizationRequest,
} from './transactional-branch-authorization';

const companyId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const branchId = '00000000-0000-4000-8000-000000000003';
const anotherBranch = '00000000-0000-4000-8000-000000000004';
const resourceId = '00000000-0000-4000-8000-000000000005';
const actor = {
  role: UserRole.MANAGER,
  isActive: true,
  primaryBranchId: branchId,
};
const grant = { branchId, canRead: true, canOperate: true };
const request = {
  companyId,
  actorId,
  allowedRoles: [UserRole.MANAGER],
  targets: [{ kind: 'BRANCH', id: branchId, action: 'READ' }],
} satisfies TransactionalBranchAuthorizationRequest;

function fixture() {
  const raw = jest.fn<Promise<unknown>, [Prisma.Sql]>();
  raw
    .mockResolvedValueOnce([{ isolation: 'read committed' }])
    .mockResolvedValueOnce([actor]);
  const grants = jest.fn().mockResolvedValue([grant]);
  const branch = jest.fn().mockResolvedValue({ id: branchId });
  const warehouse = jest.fn().mockResolvedValue({ branchId });
  const storageLocation = jest
    .fn()
    .mockResolvedValue({ warehouse: { branchId } });
  const client = {
    $queryRaw: raw,
    userBranchAccess: { findMany: grants },
    branch: { findFirst: branch },
    warehouse: { findFirst: warehouse },
    storageLocation: { findFirst: storageLocation },
  };
  return {
    client,
    tx: client as unknown as Prisma.TransactionClient,
    raw,
    grants,
    branch,
    warehouse,
    storageLocation,
  };
}

describe('transactional branch authorization', () => {
  it.each([
    ['missing request', null],
    ['malformed company', { ...request, companyId: 'invalid' }],
    ['malformed actor', { ...request, actorId: 'invalid' }],
    ['empty roles', { ...request, allowedRoles: [] }],
    ['unknown role', { ...request, allowedRoles: ['UNKNOWN'] }],
    ['empty targets', { ...request, targets: [] }],
    [
      'unknown resource kind',
      { ...request, targets: [{ ...request.targets[0], kind: 'PICK' }] },
    ],
    [
      'unknown action',
      { ...request, targets: [{ ...request.targets[0], action: 'DELETE' }] },
    ],
    [
      'malformed resource ID',
      { ...request, targets: [{ ...request.targets[0], id: 7 }] },
    ],
  ])('rejects %s without querying', async (_label, input) => {
    const { tx, raw } = fixture();
    await expect(
      authorizeBranchInTransaction(
        tx,
        input as TransactionalBranchAuthorizationRequest,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(raw).not.toHaveBeenCalled();
  });

  it('rejects the root client without querying or opening a transaction', async () => {
    const { client, raw } = fixture();
    const $transaction = jest.fn();
    const root = {
      ...client,
      $transaction,
    } as unknown as Prisma.TransactionClient;
    await expect(
      authorizeBranchInTransaction(root, request),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(raw).not.toHaveBeenCalled();
    expect($transaction).not.toHaveBeenCalled();
  });

  it('rejects non-ReadCommitted isolation before taking the row lock', async () => {
    const { tx, raw, grants } = fixture();
    raw.mockReset().mockResolvedValue([{ isolation: 'repeatable read' }]);
    await expect(
      authorizeBranchInTransaction(tx, request),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(raw).toHaveBeenCalledTimes(1);
    expect(grants).not.toHaveBeenCalled();
  });

  it('checks isolation, locks the tenant-scoped actor with bound values, then reads grants separately', async () => {
    const { tx, raw, grants, branch } = fixture();
    await expect(
      authorizeBranchInTransaction(tx, request),
    ).resolves.toBeUndefined();
    const [isolation, lock] = raw.mock.calls.map(([query]) => query);
    expect(isolation.sql).toContain("current_setting('transaction_isolation')");
    expect(lock.sql).toMatch(
      /FROM "User"\s+WHERE id = \? AND "companyId" = \?\s+FOR SHARE/,
    );
    expect(lock.values).toEqual([actorId, companyId]);
    expect(lock.sql).not.toContain('UserBranchAccess');
    expect(raw.mock.invocationCallOrder[1]).toBeLessThan(
      grants.mock.invocationCallOrder[0],
    );
    expect(grants.mock.invocationCallOrder[0]).toBeLessThan(
      branch.mock.invocationCallOrder[0],
    );
    expect(grants).toHaveBeenCalledWith({
      where: { userId: actorId, companyId },
      select: { branchId: true, canRead: true, canOperate: true },
    });
  });

  it.each([
    ['missing actor', []],
    ['inactive actor', [{ ...actor, isActive: false }]],
    [
      'persisted role outside the allowlist',
      [{ ...actor, role: UserRole.SALES }],
    ],
    ['unconfigured primary branch', [{ ...actor, primaryBranchId: null }]],
  ])('denies %s before reading grants', async (_label, rows) => {
    const { tx, raw, grants } = fixture();
    raw
      .mockReset()
      .mockResolvedValueOnce([{ isolation: 'read committed' }])
      .mockResolvedValueOnce(rows);
    await expect(
      authorizeBranchInTransaction(tx, request),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(grants).not.toHaveBeenCalled();
  });

  it('denies ADMIN without any grant even when RBAC allows ADMIN', async () => {
    const { tx, raw, grants } = fixture();
    raw
      .mockReset()
      .mockResolvedValueOnce([{ isolation: 'read committed' }])
      .mockResolvedValueOnce([{ ...actor, role: UserRole.ADMIN }]);
    grants.mockResolvedValue([]);
    await expect(
      authorizeBranchInTransaction(tx, {
        ...request,
        allowedRoles: [UserRole.ADMIN],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires a readable primary even when the target itself is authorized', async () => {
    const { tx, grants } = fixture();
    grants.mockResolvedValue([
      { ...grant, canRead: false },
      { ...grant, branchId: anotherBranch },
    ]);
    await expect(
      authorizeBranchInTransaction(tx, {
        ...request,
        targets: [{ kind: 'BRANCH', id: anotherBranch, action: 'READ' }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['READ', true, false, true],
    ['READ', false, true, false],
    ['OPERATE', true, true, true],
    ['OPERATE', true, false, false],
    ['OPERATE', false, true, false],
  ] as const)(
    '%s with canRead=%s and canOperate=%s yields %s',
    async (action, canRead, canOperate, allowed) => {
      const { tx, grants, branch } = fixture();
      grants.mockResolvedValue([
        grant,
        { branchId: anotherBranch, canRead, canOperate },
      ]);
      branch.mockResolvedValue({ id: anotherBranch });
      const authorization = authorizeBranchInTransaction(tx, {
        ...request,
        targets: [{ kind: 'BRANCH', id: anotherBranch, action }],
      });
      if (allowed) await expect(authorization).resolves.toBeUndefined();
      else
        await expect(authorization).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it('authorizes multiple targets by persisted relations across all three kinds', async () => {
    const { tx, grants, branch, warehouse, storageLocation } = fixture();
    grants.mockResolvedValue([grant, { ...grant, branchId: anotherBranch }]);
    warehouse.mockResolvedValue({ branchId: anotherBranch });
    await authorizeBranchInTransaction(tx, {
      ...request,
      targets: [
        { kind: 'BRANCH', id: branchId, action: 'READ' },
        { kind: 'WAREHOUSE', id: resourceId, action: 'OPERATE' },
        { kind: 'STORAGE_LOCATION', id: resourceId, action: 'READ' },
      ],
    });
    expect(branch).toHaveBeenCalledWith({
      where: { id: branchId, companyId },
      select: { id: true },
    });
    expect(warehouse).toHaveBeenCalledWith({
      where: { id: resourceId, companyId },
      select: { branchId: true },
    });
    expect(storageLocation).toHaveBeenCalledWith({
      where: { id: resourceId, companyId },
      select: { warehouse: { select: { branchId: true } } },
    });
  });

  it('denies the whole request when a persisted warehouse resolves to an ungranted branch', async () => {
    const { tx, warehouse } = fixture();
    warehouse.mockResolvedValue({ branchId: anotherBranch });
    await expect(
      authorizeBranchInTransaction(tx, {
        ...request,
        targets: [
          ...request.targets,
          { kind: 'WAREHOUSE', id: resourceId, action: 'READ' },
        ],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('uses the same denial for missing and foreign-tenant locations with a tenant-scoped lookup', async () => {
    const denialFor = async (rows: { id: string; companyId: string }[]) => {
      const { tx, storageLocation } = fixture();
      storageLocation.mockImplementation(
        ({ where }: { where: { id: string; companyId: string } }) =>
          Promise.resolve(
            rows.find(
              (row) => row.id === where.id && row.companyId === where.companyId,
            )
              ? { warehouse: { branchId } }
              : null,
          ),
      );
      const authorization = authorizeBranchInTransaction(tx, {
        ...request,
        targets: [{ kind: 'STORAGE_LOCATION', id: resourceId, action: 'READ' }],
      });
      await expect(authorization).rejects.toMatchObject({
        message: 'Sucursal no autorizada',
        status: 403,
      });
    };
    await denialFor([]);
    await denialFor([{ id: resourceId, companyId: anotherBranch }]);
  });

  it('looks up a duplicate once and preserves OPERATE in either order', async () => {
    for (const actions of [
      ['OPERATE', 'READ'],
      ['READ', 'OPERATE'],
    ] as const) {
      const { tx, grants, branch } = fixture();
      grants.mockResolvedValue([{ ...grant, canOperate: false }]);
      await expect(
        authorizeBranchInTransaction(tx, {
          ...request,
          targets: actions.map((action) => ({
            kind: 'BRANCH',
            id: branchId,
            action,
          })),
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(branch).toHaveBeenCalledTimes(1);
    }
  });

  it('checks fresh grants on every invocation using only the caller client', async () => {
    const { tx, raw, grants } = fixture();
    raw
      .mockResolvedValueOnce([{ isolation: 'read committed' }])
      .mockResolvedValueOnce([actor]);
    await authorizeBranchInTransaction(tx, request);
    grants.mockResolvedValue([]);
    await expect(
      authorizeBranchInTransaction(tx, request),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(raw).toHaveBeenCalledTimes(4);
    expect(grants).toHaveBeenCalledTimes(2);
  });

  it('propagates a query failure unchanged and does not continue', async () => {
    const { tx, grants, branch } = fixture();
    const failure = new Error('query failed');
    grants.mockRejectedValue(failure);
    await expect(authorizeBranchInTransaction(tx, request)).rejects.toBe(
      failure,
    );
    expect(branch).not.toHaveBeenCalled();
  });
});
