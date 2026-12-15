import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { IdempotencyRecord, InventoryPosition, Prisma } from '@prisma/client';

import { authorizeBranchInTransaction } from '../../branch-access/transactional-branch-authorization';

import { PrismaService } from '../../prisma/prisma.service';
import { InventoryService } from '../inventory.service';

import { InventoryAuthorityTransactionService } from './inventory-authority-transaction.service';

import {
  ManualPhysicalInventoryService,
  LocalizedManualOutboundInput,
  ManualPhysicalInput,
} from './manual-physical-inventory.service';

import { InventoryCompatibilityProjectionService } from './inventory-compatibility-projection.service';

import { InventoryCompatibilityHistoryService } from './inventory-compatibility-history.service';

import { PhysicalInventoryService } from './physical-inventory.service';

import {
  PhysicalRequest,
  PhysicalResult,
  physicalRequestHash,
} from './physical-inventory.contract';

import { LocalizedOutboundInput } from './localized-outbound-evidence';

import { localizedOutboundHash } from './localized-outbound.contract';

import { SaleEffectEvidence } from './sales-physical-evidence';

jest.mock('../../branch-access/transactional-branch-authorization');

const authorize = jest.mocked(authorizeBranchInTransaction);

const scope = 'INVENTORY_MANUAL_PHYSICAL_MUTATION' as const;

function fixture(authorityMode: 'PHYSICAL' | 'LEGACY' = 'PHYSICAL') {
  const companyId = randomUUID();
  const actorId = randomUUID();
  const productId = randomUUID();
  const warehouseId = randomUUID();
  const claimId = randomUUID();
  const effectId = randomUUID();

  let stock = 48;

  let claim: IdempotencyRecord | null = null;
  let effect: SaleEffectEvidence | null = null;

  const first: InventoryPosition = {
    id: '11111111-1111-4111-8111-111111111111',
    companyId,
    productId,
    inventoryBatchId: randomUUID(),
    warehouseId,
    storageLocationId: randomUUID(),
    expirationDate: null,
    state: 'AVAILABLE',
    contextType: null,
    contextId: null,
    quantity: 24,
    revision: 7,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const second: InventoryPosition = {
    ...first,
    id: '22222222-2222-4222-8222-222222222222',
    inventoryBatchId: randomUUID(),
    storageLocationId: randomUUID(),
    revision: 3,
  };

  const positions = [first, second];

  const input: LocalizedManualOutboundInput = {
    companyId,
    actorId,
    warehouseId,
    key: 'manual-out-001',
    reason: 'Salida autorizada',
    sources: [
      {
        positionId: first.id,
        quantity: 6,
        expectedRevision: 7,
      },
      {
        positionId: second.id,
        quantity: 4,
        expectedRevision: 3,
      },
    ],
  };

  function legacyInput(): ManualPhysicalInput {
    return {
      companyId,
      actorId,
      key: input.key,
      reason: input.reason,
      operation: {
        kind: 'OUT',
        sources: input.sources,
      },
    };
  }

  const findClaim = jest.fn(() => Promise.resolve(claim));

  const createClaim = jest.fn(
    (args: {
      data: {
        key: string;
        requestHash: string;
      };
    }) => {
      claim = {
        id: claimId,
        companyId,
        scope,
        key: args.data.key,
        requestHash: args.data.requestHash,
        resourceId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      return Promise.resolve(claim);
    },
  );

  const updateClaim = jest.fn((args: { data: { resourceId: string } }) => {
    if (!claim) {
      throw new Error('Missing claim');
    }

    claim = {
      ...claim,
      resourceId: args.data.resourceId,
    };

    return Promise.resolve(claim);
  });

  const findPositions = jest.fn(
    (args: {
      where: {
        companyId: string;
        id: { in: string[] };
      };
    }) =>
      Promise.resolve(
        positions.filter(
          (p) =>
            p.companyId === args.where.companyId &&
            args.where.id.in.includes(p.id),
        ),
      ),
  );

  const query = jest.fn((query: Prisma.Sql) => {
    void query;
    return Promise.resolve([]);
  });

  const createMovement = jest.fn().mockResolvedValue({ id: randomUUID() });

  const tx = {
    $queryRaw: query,

    user: {
      findFirst: jest.fn().mockResolvedValue({
        id: actorId,
        role: 'WAREHOUSE',
        isActive: true,
      }),
    },

    inventoryPosition: {
      findMany: findPositions,
    },

    idempotencyRecord: {
      findUnique: findClaim,
      create: createClaim,
      update: updateClaim,
    },

    inventoryPhysicalEffect: {
      findFirst: jest.fn(() => Promise.resolve(effect)),
      findFirstOrThrow: jest.fn(() => Promise.resolve(effect)),
    },

    inventoryPhysicalEffectLine: {
      findMany: jest.fn(() => Promise.resolve(effect?.lines ?? [])),
    },

    product: {
      findMany: jest.fn(() => Promise.resolve([{ id: productId, stock }])),
    },

    inventoryMovement: {
      create: createMovement,
    },
  } as unknown as Prisma.TransactionClient;

  function persistEffect(
    request: PhysicalRequest,
    requestHash: string,
  ): Promise<PhysicalResult> {
    if (request.operation.kind !== 'DEFINITIVE_OUT') {
      throw new Error('Unexpected operation');
    }

    const lines = request.operation.debits.map((debit, index) => {
      const position = positions.find((p) => p.id === debit.sourceId);

      if (!position) {
        throw new Error('Missing position');
      }

      return {
        id: randomUUID(),
        companyId,
        effectId,
        positionId: position.id,
        sequence: index + 1,
        delta: -debit.quantity,
        quantityBefore: position.quantity,
        quantityAfter: position.quantity - debit.quantity,
        revisionBefore: position.revision,
        revisionAfter: position.revision + 1,
        position,
      };
    });

    const header: SaleEffectEvidence = {
      id: effectId,
      companyId,
      actorId: request.actorId,
      originType: request.origin.type,
      originId: request.origin.id,
      originOperation: request.origin.operation,
      kind: 'DEFINITIVE_OUT',
      requestHash,
      reason: request.reason ?? null,
      occurredAt: new Date(),
      createdAt: new Date(),
      lineCount: lines.length,
      lines,
    };

    effect = header;

    return Promise.resolve({
      replay: false,
      effect: header,
      projectionDeltas: [
        {
          productId,
          ownedDelta: -10,
        },
      ],
    });
  }

  const debitLocalizedOutbound = jest.fn(
    (_tx: Prisma.TransactionClient, outbound: LocalizedOutboundInput) =>
      persistEffect(
        outbound.request,
        localizedOutboundHash(
          outbound.request,
          outbound.warehouseId,
          positions,
        ),
      ),
  );

  const applyLegacy = jest.fn(
    (_tx: Prisma.TransactionClient, request: PhysicalRequest) =>
      persistEffect(request, physicalRequestHash(request)),
  );

  const applyProjection = jest.fn(() => {
    stock -= 10;
    return Promise.resolve();
  });

  // Every attempt receives a distinct transaction object.
  const authorityRun = jest.fn(
    (
      _companyId: string,
      action: (
        tx: Prisma.TransactionClient,
        mode: 'PHYSICAL' | 'LEGACY',
      ) => Promise<unknown>,
    ) => action({ ...tx }, authorityMode),
  );

  const authority = {
    run: authorityRun,
  } as unknown as InventoryAuthorityTransactionService;

  const manual = new ManualPhysicalInventoryService(
    {
      debitLocalizedOutbound,
      apply: applyLegacy,
    } as unknown as PhysicalInventoryService,
    {
      apply: applyProjection,
    } as unknown as InventoryCompatibilityProjectionService,
    new InventoryCompatibilityHistoryService(),
  );

  const inventory = new InventoryService(
    {} as PrismaService,
    authority,
    manual,
  );

  return {
    companyId,
    actorId,
    productId,
    warehouseId,
    claimId,
    effectId,
    positions,
    input,
    legacyInput,
    inventory,
    findClaim,
    createClaim,
    updateClaim,
    debitLocalizedOutbound,
    applyLegacy,
    applyProjection,
    createMovement,
    authorityRun,
    query,
    readClaim: () => claim,
    corruptEffectHash: () => {
      if (!effect) {
        throw new Error('Missing effect');
      }

      effect.requestHash = 'invalid-hash';
    },
    execute: () => inventory.createLocalizedPhysicalOutbound(input),
  };
}

function uniqueViolation(target: string[]) {
  return new Prisma.PrismaClientKnownRequestError('Unique violation', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target },
  });
}

describe('INV-V2-09 localized manual outbound', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    authorize.mockResolvedValue(undefined);
  });

  it('writes a localized OUT, projections and history', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result.replay).toBe(false);

    expect(f.createClaim).toHaveBeenCalledTimes(1);

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);

    expect(f.applyLegacy).not.toHaveBeenCalled();

    expect(f.applyProjection).toHaveBeenCalledTimes(1);

    expect(f.createMovement).toHaveBeenCalledTimes(2);

    expect(result.effect.originId).toBe(f.claimId);

    expect(f.readClaim()?.resourceId).toBe(f.effectId);

    expect(f.createMovement).toHaveBeenNthCalledWith(1, {
      data: {
        companyId: f.companyId,
        productId: f.productId,
        batchId: f.positions[0].inventoryBatchId,
        movementType: 'OUT',
        quantity: 6,
        balance: 42,
        unitCost: undefined,
        referenceType: scope,
        referenceId: f.effectId,
        createdBy: f.actorId,
        notes: f.input.reason,
      },
    });

    expect(f.createMovement).toHaveBeenNthCalledWith(2, {
      data: {
        companyId: f.companyId,
        productId: f.productId,
        batchId: f.positions[1].inventoryBatchId,
        movementType: 'OUT',
        quantity: 4,
        balance: 38,
        unitCost: undefined,
        referenceType: scope,
        referenceId: f.effectId,
        createdBy: f.actorId,
        notes: f.input.reason,
      },
    });
  });

  it('replays historical quantities and revisions', async () => {
    const f = fixture();

    await f.execute();

    f.positions[0].quantity = 1;
    f.positions[0].revision = 20;
    f.positions[1].quantity = 2;
    f.positions[1].revision = 21;

    const result = await f.execute();

    expect(result.replay).toBe(true);
    expect(result.effect.id).toBe(f.effectId);

    expect(result.projectionDeltas).toEqual([]);

    expect(result.effect.lines[0].revisionBefore).toBe(7);

    expect(result.effect.lines[0]).not.toHaveProperty('position');

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);

    expect(f.createMovement).toHaveBeenCalledTimes(2);
  });

  it.each(['quantity', 'revision', 'reason'] as const)(
    'rejects a changed %s on replay',
    async (field) => {
      const f = fixture();

      await f.execute();

      if (field === 'quantity') {
        f.input.sources[0].quantity = 5;
      } else if (field === 'revision') {
        f.input.sources[0].expectedRevision = 8;
      } else {
        f.input.reason = 'Otro motivo';
      }

      await expect(f.execute()).rejects.toMatchObject({
        response: {
          code: 'PHYSICAL_EFFECT_MISMATCH',
        },
      });

      expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects replay by another actor', async () => {
    const f = fixture();

    await f.execute();

    f.input.actorId = randomUUID();

    await expect(f.execute()).rejects.toMatchObject({
      response: {
        code: 'PHYSICAL_EFFECT_MISMATCH',
      },
    });

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('reauthorizes persisted sources on replay', async () => {
    const f = fixture();

    await f.execute();

    authorize
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ForbiddenException());

    await expect(f.execute()).rejects.toBeInstanceOf(ForbiddenException);

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('requires an outbound reason', async () => {
    const f = fixture();

    f.input.reason = '   ';

    await expect(f.execute()).rejects.toThrow();

    expect(f.createClaim).not.toHaveBeenCalled();
    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
  });

  it('rejects cross-warehouse sources', async () => {
    const f = fixture();

    f.positions[1].warehouseId = randomUUID();

    await expect(f.execute()).rejects.toBeInstanceOf(ForbiddenException);

    expect(f.createClaim).not.toHaveBeenCalled();
  });

  it('does not fall back to legacy authority', async () => {
    const f = fixture('LEGACY');

    await expect(f.execute()).rejects.toMatchObject({
      code: 'PHYSICAL_AUTHORITY_REQUIRED',
    });

    expect(f.createClaim).not.toHaveBeenCalled();
    expect(f.applyLegacy).not.toHaveBeenCalled();
  });

  it('rejects localized sources through generic OUT', async () => {
    const f = fixture();

    await expect(
      f.inventory.createPhysicalMovement(f.legacyInput()),
    ).rejects.toMatchObject({
      response: {
        code: 'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      },
    });

    expect(f.createClaim).not.toHaveBeenCalled();
    expect(f.applyLegacy).not.toHaveBeenCalled();
  });

  it('rejects generic OUT replay of localized sources', async () => {
    const f = fixture();

    await f.execute();

    await expect(
      f.inventory.createPhysicalMovement(f.legacyInput()),
    ).rejects.toMatchObject({
      response: {
        code: 'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      },
    });

    expect(f.applyLegacy).not.toHaveBeenCalled();
    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('preserves legacy V1 OUT and replay', async () => {
    const f = fixture();

    for (const position of f.positions) {
      position.warehouseId = null;
      position.storageLocationId = null;
    }

    const request: PhysicalRequest = {
      companyId: f.companyId,
      actorId: f.actorId,
      reason: f.input.reason,
      origin: {
        type: scope,
        id: 'BUSINESS_HASH',
        operation: 'OUT',
      },
      operation: {
        kind: 'DEFINITIVE_OUT',
        debits: f.input.sources.map((source) => ({
          sourceId: source.positionId,
          quantity: source.quantity,
          expectedSourceRevision: source.expectedRevision,
        })),
      },
    };

    const result = await f.inventory.createPhysicalMovement(f.legacyInput());

    expect(result.replay).toBe(false);

    expect(f.readClaim()?.requestHash).toBe(physicalRequestHash(request));

    const replay = await f.inventory.createPhysicalMovement(f.legacyInput());

    expect(replay.replay).toBe(true);
    expect(f.applyLegacy).toHaveBeenCalledTimes(1);

    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
  });

  it('uses fresh authorization after a key collision', async () => {
    const f = fixture();

    await f.execute();

    authorize.mockClear();
    f.authorityRun.mockClear();

    f.findClaim.mockResolvedValueOnce(null);

    f.createClaim.mockRejectedValueOnce(
      uniqueViolation(['companyId', 'scope', 'key']),
    );

    const result = await f.execute();

    expect(result.replay).toBe(true);

    expect(f.authorityRun).toHaveBeenCalledTimes(2);

    expect(authorize).toHaveBeenCalledTimes(3);

    expect(authorize.mock.calls[0][0]).not.toBe(authorize.mock.calls[1][0]);

    expect(authorize.mock.calls[1][0]).toBe(authorize.mock.calls[2][0]);

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('does not retry an unrelated unique violation', async () => {
    const f = fixture();

    const error = uniqueViolation(['id']);

    f.createClaim.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);

    expect(f.authorityRun).toHaveBeenCalledTimes(1);

    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
  });

  it('rejects corrupted historical effect evidence', async () => {
    const f = fixture();

    await f.execute();

    f.corruptEffectHash();

    await expect(f.execute()).rejects.toMatchObject({
      response: {
        code: 'PHYSICAL_EFFECT_MISMATCH',
      },
    });

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('restricts the legacy positions reader', async () => {
    const f = fixture();

    await f.inventory.findPhysicalPositions(f.companyId, f.productId);

    expect(f.query).toHaveBeenCalledTimes(1);

    const [sql] = f.query.mock.calls[0];

    expect(sql.sql).toContain('pos."warehouseId" IS NULL');

    expect(sql.sql).toContain('pos."storageLocationId" IS NULL');
  });
});
