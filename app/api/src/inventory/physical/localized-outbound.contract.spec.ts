import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { authorizeBranchInTransaction } from '../../branch-access/transactional-branch-authorization';

import {
  LocalizedOutboundPosition,
  localizedOutboundHash,
} from './localized-outbound.contract';

import {
  authorizeLocalizedOutboundSources,
  requireLocalizedOutboundAuthorization,
} from './localized-outbound.authorization';

import {
  physicalRequestHash,
  PhysicalRequest,
} from './physical-inventory.contract';

jest.mock('../../branch-access/transactional-branch-authorization');

const authorize = jest.mocked(authorizeBranchInTransaction);

function fixture() {
  const companyId = randomUUID();
  const actorId = randomUUID();
  const warehouseId = randomUUID();

  const first: LocalizedOutboundPosition = {
    id: randomUUID(),
    companyId,
    productId: randomUUID(),
    inventoryBatchId: null,
    warehouseId,
    storageLocationId: randomUUID(),
    expirationDate: null,
    state: 'AVAILABLE',
    contextType: null,
    contextId: null,
  };

  const second: LocalizedOutboundPosition = {
    ...first,
    id: randomUUID(),
    inventoryBatchId: randomUUID(),
    storageLocationId: randomUUID(),
  };

  const positions = [first, second];

  const request = {
    companyId,
    actorId,
    origin: {
      type: 'SALE',
      id: randomUUID(),
      operation: 'CONFIRM',
    },
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits: [
        {
          sourceId: first.id,
          quantity: 6,
          expectedSourceRevision: 2,
        },
        {
          sourceId: second.id,
          quantity: 4,
          expectedSourceRevision: 3,
        },
      ],
    },
  } satisfies PhysicalRequest;

  const findMany = jest.fn().mockResolvedValue(positions);

  const tx = {
    inventoryPosition: { findMany },
  } as unknown as Prisma.TransactionClient;

  const selection = {
    companyId,
    actorId,
    warehouseId,
    mode: 'SALE' as const,
    debits: request.operation.debits,
  };

  return {
    companyId,
    actorId,
    warehouseId,
    positions,
    request,
    tx,
    selection,
    findMany,
  };
}

describe('INV-V2-09 localized outbound', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    authorize.mockResolvedValue(undefined);
  });

  it('canonicalizes source ordering', () => {
    const f = fixture();

    expect(localizedOutboundHash(f.request, f.warehouseId, f.positions)).toBe(
      localizedOutboundHash(
        {
          ...f.request,
          operation: {
            kind: 'DEFINITIVE_OUT',
            debits: [...f.request.operation.debits].reverse(),
          },
        },
        f.warehouseId,
        [...f.positions].reverse(),
      ),
    );
  });

  it('separates localized intent from V1', () => {
    const f = fixture();

    expect(
      localizedOutboundHash(f.request, f.warehouseId, f.positions),
    ).not.toBe(physicalRequestHash(f.request));
  });

  it.each(['quantity', 'revision'] as const)(
    'binds the requested %s',
    (field) => {
      const f = fixture();

      const changed = {
        ...f.request,
        operation: {
          kind: 'DEFINITIVE_OUT' as const,
          debits: f.request.operation.debits.map((debit, index) =>
            index !== 0
              ? debit
              : {
                  ...debit,
                  ...(field === 'quantity'
                    ? { quantity: 7 }
                    : { expectedSourceRevision: 8 }),
                },
          ),
        },
      };

      expect(
        localizedOutboundHash(f.request, f.warehouseId, f.positions),
      ).not.toBe(localizedOutboundHash(changed, f.warehouseId, f.positions));
    },
  );

  it('rejects duplicate sources', () => {
    const f = fixture();

    expect(() =>
      localizedOutboundHash(
        {
          ...f.request,
          operation: {
            kind: 'DEFINITIVE_OUT',
            debits: [
              ...f.request.operation.debits,
              f.request.operation.debits[0],
            ],
          },
        },
        f.warehouseId,
        f.positions,
      ),
    ).toThrow();
  });

  it('rejects a mixed legacy source', () => {
    const f = fixture();

    expect(() =>
      localizedOutboundHash(f.request, f.warehouseId, [
        f.positions[0],
        {
          ...f.positions[1],
          warehouseId: null,
          storageLocationId: null,
        },
      ]),
    ).toThrow();
  });

  it('authorizes warehouse and bins for sales', async () => {
    const f = fixture();

    const grant = await authorizeLocalizedOutboundSources(f.tx, f.selection);

    expect(authorize).toHaveBeenCalledWith(f.tx, {
      companyId: f.companyId,
      actorId: f.actorId,
      allowedRoles: ['ADMIN', 'MANAGER', 'SALES'],
      targets: [
        {
          kind: 'WAREHOUSE',
          id: f.warehouseId,
          action: 'OPERATE',
        },
        ...f.positions
          .flatMap((p) => (p.storageLocationId ? [p.storageLocationId] : []))
          .sort()
          .map((id) => ({
            kind: 'STORAGE_LOCATION',
            id,
            action: 'OPERATE',
          })),
      ],
    });

    expect(() =>
      requireLocalizedOutboundAuthorization(
        f.tx,
        grant,
        f.request,
        f.warehouseId,
        f.positions,
      ),
    ).not.toThrow();
  });

  it('uses warehouse roles for manual OUT', async () => {
    const f = fixture();

    await authorizeLocalizedOutboundSources(f.tx, {
      ...f.selection,
      mode: 'MANUAL_OUT',
      reason: 'Salida autorizada',
    });

    expect(authorize.mock.calls[0][1].allowedRoles).toEqual([
      'ADMIN',
      'MANAGER',
      'WAREHOUSE',
    ]);
  });

  it('rejects cross-warehouse positions', async () => {
    const f = fixture();

    f.findMany.mockResolvedValue([
      f.positions[0],
      {
        ...f.positions[1],
        warehouseId: randomUUID(),
      },
    ]);

    await expect(
      authorizeLocalizedOutboundSources(f.tx, f.selection),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(authorize).not.toHaveBeenCalled();
  });

  it('propagates denied branch permission', async () => {
    const f = fixture();

    authorize.mockRejectedValue(new ForbiddenException());

    await expect(
      authorizeLocalizedOutboundSources(f.tx, f.selection),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects authorization in another transaction', async () => {
    const f = fixture();

    const grant = await authorizeLocalizedOutboundSources(f.tx, f.selection);

    const otherTx = {
      ...f.tx,
    };

    expect(() =>
      requireLocalizedOutboundAuthorization(
        otherTx,
        grant,
        f.request,
        f.warehouseId,
        f.positions,
      ),
    ).toThrow();
  });

  it('rejects authorization for another actor', async () => {
    const f = fixture();

    const grant = await authorizeLocalizedOutboundSources(f.tx, f.selection);

    expect(() =>
      requireLocalizedOutboundAuthorization(
        f.tx,
        grant,
        {
          ...f.request,
          actorId: randomUUID(),
        },
        f.warehouseId,
        f.positions,
      ),
    ).toThrow();
  });
});
