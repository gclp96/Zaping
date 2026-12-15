import { randomUUID } from 'node:crypto';
import { InventoryPosition, Prisma, Product } from '@prisma/client';

import { authorizeBranchInTransaction } from '../../branch-access/transactional-branch-authorization';

import { authorizeLocalizedOutboundSources } from './localized-outbound.authorization';

import { localizedOutboundHash } from './localized-outbound.contract';

import { PhysicalRequest } from './physical-inventory.contract';

import { PhysicalInventoryRepository } from './physical-inventory.repository';

import { PhysicalInventoryService } from './physical-inventory.service';

jest.mock('../../branch-access/transactional-branch-authorization');

type FixtureOptions = {
  manual?: boolean;
  quantity?: number;
  revision?: number;
  expirationDate?: Date;
};

function fixture(options: FixtureOptions = {}) {
  const companyId = randomUUID();
  const actorId = randomUUID();
  const warehouseId = randomUUID();
  const productId = randomUUID();
  const originId = randomUUID();
  const effectId = randomUUID();

  const position: InventoryPosition = {
    id: randomUUID(),
    companyId,
    productId,
    inventoryBatchId: null,
    warehouseId,
    storageLocationId: randomUUID(),
    expirationDate: options.expirationDate ?? null,
    state: 'AVAILABLE',
    contextType: null,
    contextId: null,
    quantity: options.quantity ?? 48,
    revision: options.revision ?? 7,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const product = {
    id: productId,
    companyId,
    inventoryTracking: 'QUANTITY',
    lotTracking: 'NONE',
    isActive: true,
  } as Product;

  const request = {
    companyId,
    actorId,
    origin: {
      type: options.manual ? 'INVENTORY_MANUAL_PHYSICAL_MUTATION' : 'SALE',
      id: originId,
      operation: options.manual ? 'OUT' : 'CONFIRM',
    },
    ...(options.manual ? { reason: 'Salida autorizada' } : {}),
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits: [
        {
          sourceId: position.id,
          quantity: 10,
          expectedSourceRevision: 7,
        },
      ],
    },
  } satisfies PhysicalRequest;

  const businessHash = localizedOutboundHash(
    {
      ...request,
      origin: {
        ...request.origin,
        id: 'BUSINESS_HASH',
      },
    },
    warehouseId,
    [position],
  );

  const query = jest.fn().mockResolvedValue([
    options.manual
      ? {
          current: true,
          requestHash: businessHash,
        }
      : { current: true },
  ]);

  const sale = {
    id: originId,
    companyId,
    status: 'CONFIRMED',
    quoteId: null,
    quote: null,
    items: [
      {
        id: randomUUID(),
        productId,
        quantity: 10,
      },
    ],
  };

  const findSale = jest.fn().mockResolvedValue(sale);

  const findPositions = jest.fn().mockResolvedValue([position]);

  const updatePosition = jest.fn().mockResolvedValue({ count: 1 });

  const createEffect = jest.fn().mockResolvedValue({ id: effectId });

  const findEffect = jest.fn().mockResolvedValue(null);

  const appendLines = jest.fn(
    ({ data }: { data: Prisma.InventoryPhysicalEffectLineCreateManyInput[] }) =>
      Promise.resolve(
        data.map((line) => ({
          ...line,
          id: randomUUID(),
        })),
      ),
  );

  const tx = {
    $queryRaw: query,
    sale: {
      findFirst: findSale,
    },
    inventoryPosition: {
      findMany: findPositions,
      updateMany: updatePosition,
      groupBy: jest.fn().mockResolvedValue([
        {
          productId,
          _sum: {
            quantity: position.quantity,
          },
        },
      ]),
    },
    inventoryPhysicalEffect: {
      findUnique: findEffect,
      create: createEffect,
    },
    inventoryPhysicalEffectLine: {
      createManyAndReturn: appendLines,
    },
    user: {
      findFirst: jest.fn().mockResolvedValue({
        id: actorId,
      }),
    },
    company: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: 'America/Hermosillo',
      }),
    },
  } as unknown as Prisma.TransactionClient;

  const repository = new PhysicalInventoryRepository();

  jest.spyOn(repository, 'lockProducts').mockResolvedValue([product]);

  jest.spyOn(repository, 'lockBatches').mockResolvedValue([]);

  const lockPositions = jest
    .spyOn(repository, 'lockPositions')
    .mockResolvedValue([position]);

  const service = new PhysicalInventoryService(repository);

  async function input() {
    const authorization = await authorizeLocalizedOutboundSources(tx, {
      companyId,
      actorId,
      warehouseId,
      mode: options.manual ? 'MANUAL_OUT' : 'SALE',
      debits: request.operation.debits,
      reason: request.reason,
    });

    return {
      request,
      warehouseId,
      authorization,
    };
  }

  return {
    tx,
    service,
    repository,
    request,
    position,
    warehouseId,
    effectId,
    query,
    sale,
    findSale,
    createEffect,
    findEffect,
    updatePosition,
    appendLines,
    lockPositions,
    input,
  };
}

describe('INV-V2-09 localized outbound writer', () => {
  beforeEach(() => {
    jest.resetAllMocks();

    jest.mocked(authorizeBranchInTransaction).mockResolvedValue(undefined);
  });

  it('writes the exact authorized sale debit', async () => {
    const f = fixture();

    const result = await f.service.debitLocalizedOutbound(
      f.tx,
      await f.input(),
    );

    expect(result.replay).toBe(false);

    expect(f.updatePosition).toHaveBeenCalledTimes(1);

    expect(f.updatePosition).toHaveBeenCalledWith({
      where: {
        id: f.position.id,
        companyId: f.position.companyId,
        productId: f.position.productId,
        inventoryBatchId: null,
        warehouseId: f.warehouseId,
        storageLocationId: f.position.storageLocationId,
        expirationDate: null,
        state: 'AVAILABLE',
        contextType: null,
        contextId: null,
        revision: 7,
        quantity: {
          gte: 10,
        },
      },
      data: {
        quantity: {
          increment: -10,
        },
        revision: {
          increment: 1,
        },
      },
    });

    expect(f.createEffect).toHaveBeenCalledWith({
      data: {
        companyId: f.request.companyId,
        actorId: f.request.actorId,
        originType: 'SALE',
        originId: f.request.origin.id,
        originOperation: 'CONFIRM',
        kind: 'DEFINITIVE_OUT',
        requestHash: localizedOutboundHash(f.request, f.warehouseId, [
          f.position,
        ]),
        lineCount: 1,
        reason: undefined,
      },
    });

    expect(result.effect.lines).toHaveLength(1);

    expect(result.effect.lines[0]).toMatchObject({
      positionId: f.position.id,
      delta: -10,
      quantityBefore: 48,
      quantityAfter: 38,
      revisionBefore: 7,
      revisionAfter: 8,
    });

    expect(result.projectionDeltas).toEqual([
      {
        productId: f.position.productId,
        ownedDelta: -10,
      },
    ]);
  });

  it('accepts a valid current manual claim', async () => {
    const f = fixture({ manual: true });

    const result = await f.service.debitLocalizedOutbound(
      f.tx,
      await f.input(),
    );

    expect(result.replay).toBe(false);
    expect(f.updatePosition).toHaveBeenCalledTimes(1);

    expect(f.findSale).not.toHaveBeenCalled();
  });

  it('rejects a previously committed sale as a new writer origin', async () => {
    const f = fixture();

    f.query.mockResolvedValue([{ current: false }]);

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects a debit not matching sale quantities', async () => {
    const f = fixture();

    f.findSale.mockResolvedValue({
      ...f.sale,
      items: [
        {
          ...f.sale.items[0],
          quantity: 11,
        },
      ],
    });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects a mismatched manual claim hash', async () => {
    const f = fixture({ manual: true });

    f.query.mockResolvedValue([
      {
        current: true,
        requestHash: 'invalid-hash',
      },
    ]);

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects a stale source revision', async () => {
    const f = fixture({ revision: 8 });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'STALE_INVENTORY_REVISION',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects insufficient source availability', async () => {
    const f = fixture({ quantity: 9 });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'INSUFFICIENT_PHYSICAL_AVAILABILITY',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('revalidates source identity after locking', async () => {
    const f = fixture();

    const input = await f.input();

    f.lockPositions.mockResolvedValue([
      {
        ...f.position,
        storageLocationId: randomUUID(),
      },
    ]);

    await expect(
      f.service.debitLocalizedOutbound(f.tx, input),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('keeps generic physical OUT legacy-only', async () => {
    const f = fixture();

    await expect(f.service.apply(f.tx, f.request)).rejects.toMatchObject({
      code: 'PHYSICAL_SOURCE_NOT_ELIGIBLE',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects a failed localized CAS', async () => {
    const f = fixture();

    f.updatePosition.mockResolvedValue({
      count: 0,
    });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_POSITION_CONFLICT',
    });

    expect(f.appendLines).not.toHaveBeenCalled();
  });

  it('does not write a second committed effect', async () => {
    const f = fixture();

    f.findEffect.mockResolvedValue({
      id: f.effectId,
    });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_CLAIM_CONFLICT',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects expired localized stock', async () => {
    const f = fixture({
      expirationDate: new Date('2000-01-01T00:00:00.000Z'),
    });

    await expect(
      f.service.debitLocalizedOutbound(f.tx, await f.input()),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_SOURCE_NOT_ELIGIBLE',
    });

    expect(f.updatePosition).not.toHaveBeenCalled();
  });

  it('rejects forged outbound authorization', async () => {
    const f = fixture();

    await expect(
      f.service.debitLocalizedOutbound(f.tx, {
        request: f.request,
        warehouseId: f.warehouseId,
        authorization: {},
      }),
    ).rejects.toMatchObject({
      code: 'INVENTORY_TENANT_MISMATCH',
    });

    expect(f.createEffect).not.toHaveBeenCalled();
    expect(f.updatePosition).not.toHaveBeenCalled();
  });
});
