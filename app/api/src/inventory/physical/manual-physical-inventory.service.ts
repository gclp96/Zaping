import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  MAX_PHYSICAL_QUANTITY,
  PhysicalRequest,
  PhysicalResult,
} from './physical-inventory.contract';
import {
  authorizeLocalizedOutboundSources,
  requireLocalizedOutboundAuthorization,
} from './localized-outbound.authorization';
import { localizedOutboundHash } from './localized-outbound.contract';
import { PhysicalInventoryService } from './physical-inventory.service';
import {
  PhysicalOperation,
  isLegacyPosition,
  normalizePhysicalRequest,
  physicalRequestHash,
  requirePhysical,
} from './physical-inventory.contract';
import {
  InventoryCompatibilityProjectionService,
  requireTransaction,
} from './inventory-compatibility-projection.service';
import { InventoryCompatibilityHistoryService } from './inventory-compatibility-history.service';

export type ManualPhysicalInput = {
  companyId: string;
  actorId: string;
  key: string;
  reason?: string;
  operation:
    | {
        kind: 'IN';
        productId: string;
        batchId: string | null;
        quantity: number;
      }
    | {
        kind: 'OUT';
        sources: {
          positionId: string;
          quantity: number;
          expectedRevision: number;
        }[];
      }
    | {
        kind: 'COUNT_CORRECTION';
        positionId: string;
        countedQuantity: number;
        expectedRevision: number;
      };
};
export type LocalizedManualOutboundInput = {
  companyId: string;
  actorId: string;
  warehouseId: string;
  key: string;
  reason: string;
  sources: {
    positionId: string;
    quantity: number;
    expectedRevision: number;
  }[];
};

const scope = 'INVENTORY_MANUAL_PHYSICAL_MUTATION' as const;

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

@Injectable()
export class ManualPhysicalInventoryService {
  constructor(
    private readonly physical: PhysicalInventoryService,
    private readonly projections: InventoryCompatibilityProjectionService,
    private readonly history: InventoryCompatibilityHistoryService,
  ) {}

  async executeLocalizedOutbound(
    tx: Prisma.TransactionClient,
    input: LocalizedManualOutboundInput,
  ): Promise<PhysicalResult> {
    requireTransaction(tx);

    requirePhysical(
      input &&
        typeof input.key === 'string' &&
        typeof input.reason === 'string' &&
        input.reason.trim().length > 0 &&
        isArrayValue(input.sources) &&
        input.sources.length > 0 &&
        input.sources.length <= 1000,
    );

    const key = input.key.trim();
    requirePhysical(key.length > 0 && key.length <= 128);

    const debits = input.sources.map((source) => {
      requirePhysical(
        source &&
          typeof source.positionId === 'string' &&
          Number.isInteger(source.expectedRevision) &&
          source.expectedRevision >= 0 &&
          source.expectedRevision <= MAX_PHYSICAL_QUANTITY,
      );

      return {
        sourceId: source.positionId.toLowerCase(),
        quantity: source.quantity,
        expectedSourceRevision: source.expectedRevision,
      };
    });

    const authorization = await authorizeLocalizedOutboundSources(tx, {
      companyId: input.companyId,
      actorId: input.actorId,
      warehouseId: input.warehouseId,
      mode: 'MANUAL_OUT',
      debits,
      reason: input.reason,
    });

    const warehouseId = input.warehouseId.toLowerCase();

    const request = normalizePhysicalRequest({
      companyId: input.companyId,
      actorId: input.actorId,
      reason: input.reason,
      origin: {
        type: scope,
        id: 'BUSINESS_HASH',
        operation: 'OUT',
      },
      operation: {
        kind: 'DEFINITIVE_OUT',
        debits,
      },
    });

    const positions = await tx.inventoryPosition.findMany({
      where: {
        companyId: input.companyId,
        id: {
          in: debits.map((debit) => debit.sourceId),
        },
      },
    });

    requireLocalizedOutboundAuthorization(
      tx,
      authorization,
      request,
      warehouseId,
      positions,
    );

    const requestHash = localizedOutboundHash(request, warehouseId, positions);

    const existing = await tx.idempotencyRecord.findUnique({
      where: {
        companyId_scope_key: {
          companyId: input.companyId,
          scope,
          key,
        },
      },
    });

    if (existing) {
      requirePhysical(existing.resourceId, 'PHYSICAL_EFFECT_CLAIM_CONFLICT');

      const effect = await tx.inventoryPhysicalEffect.findFirst({
        where: {
          id: existing.resourceId,
          companyId: input.companyId,
        },
        include: {
          lines: {
            include: { position: true },
            orderBy: { sequence: 'asc' },
          },
        },
      });

      const mismatch = 'PHYSICAL_EFFECT_MISMATCH' as const;

      requirePhysical(
        effect &&
          effect.companyId === input.companyId &&
          effect.originType === scope &&
          effect.originOperation === 'OUT' &&
          effect.kind === 'DEFINITIVE_OUT' &&
          effect.lines.length > 0 &&
          effect.lines.length <= 1000 &&
          effect.lines.length === effect.lineCount &&
          effect.reason,
        mismatch,
      );

      const originalWarehouse = effect.lines[0].position.warehouseId;

      requirePhysical(originalWarehouse, mismatch);

      const historicalPositions = effect.lines.map((line) => line.position);

      const seen = new Set<string>();

      for (const [index, line] of effect.lines.entries()) {
        const position = line.position;

        requirePhysical(
          line.companyId === input.companyId &&
            line.effectId === effect.id &&
            line.positionId === position.id &&
            position.companyId === input.companyId &&
            position.warehouseId === originalWarehouse &&
            position.state === 'AVAILABLE' &&
            position.contextType === null &&
            position.contextId === null &&
            !seen.has(position.id) &&
            line.sequence === index + 1 &&
            Number.isInteger(line.delta) &&
            line.delta < 0 &&
            Number.isInteger(line.quantityBefore) &&
            line.quantityBefore > 0 &&
            line.quantityBefore <= MAX_PHYSICAL_QUANTITY &&
            Number.isInteger(line.quantityAfter) &&
            line.quantityAfter >= 0 &&
            line.quantityAfter === line.quantityBefore + line.delta &&
            Number.isInteger(line.revisionBefore) &&
            line.revisionBefore >= 0 &&
            line.revisionBefore < MAX_PHYSICAL_QUANTITY &&
            line.revisionAfter === line.revisionBefore + 1,
          mismatch,
        );

        seen.add(position.id);
      }

      const historicalDebits = effect.lines.map((line) => ({
        sourceId: line.positionId,
        quantity: -line.delta,
        expectedSourceRevision: line.revisionBefore,
      }));

      const historicalRequest: PhysicalRequest = {
        companyId: input.companyId,
        actorId: input.actorId,
        reason: effect.reason,
        origin: {
          type: scope,
          id: 'BUSINESS_HASH',
          operation: 'OUT',
        },
        operation: {
          kind: 'DEFINITIVE_OUT',
          debits: historicalDebits,
        },
      };

      // Reauthorize the persisted sources before
      // comparing the original and requested intent.

      const historicalAuthorization = await authorizeLocalizedOutboundSources(
        tx,
        {
          companyId: input.companyId,
          actorId: input.actorId,
          warehouseId: originalWarehouse,
          mode: 'MANUAL_OUT',
          reason: effect.reason,
          debits: historicalDebits,
        },
      );

      requireLocalizedOutboundAuthorization(
        tx,
        historicalAuthorization,
        historicalRequest,
        originalWarehouse,
        historicalPositions,
      );

      const historicalHash = localizedOutboundHash(
        historicalRequest,
        originalWarehouse,
        historicalPositions,
      );

      const effectHash = localizedOutboundHash(
        {
          ...historicalRequest,
          origin: {
            ...historicalRequest.origin,
            id: existing.id,
          },
        },
        originalWarehouse,
        historicalPositions,
      );

      requirePhysical(
        effect.actorId === input.actorId &&
          effect.originId === existing.id &&
          existing.requestHash === historicalHash &&
          effect.requestHash === effectHash &&
          requestHash === historicalHash,
        mismatch,
      );

      const { lines: persistedLines, ...header } = effect;

      return {
        replay: true,
        effect: {
          ...header,
          lines: persistedLines.map(({ position: _position, ...line }) => {
            void _position;
            return line;
          }),
        },
        projectionDeltas: [],
      };
    }

    const claim = await tx.idempotencyRecord.create({
      data: {
        companyId: input.companyId,
        scope,
        key,
        requestHash,
      },
    });

    const result = await this.physical.debitLocalizedOutbound(tx, {
      warehouseId,
      authorization,
      request: {
        ...request,
        origin: {
          ...request.origin,
          id: claim.id,
        },
      },
    });

    requirePhysical(!result.replay, 'PHYSICAL_EFFECT_MISMATCH');

    await this.projections.apply(tx, input.companyId, result);

    await this.history.write(tx, result);

    await tx.idempotencyRecord.update({
      where: { id: claim.id },
      data: { resourceId: result.effect.id },
    });

    return result;
  }

  // No transaction/retry owner here. The outer owner must abort and classify key
  // collisions in a fresh transaction; re-invoking execute then returns replay.
  async execute(tx: Prisma.TransactionClient, input: ManualPhysicalInput) {
    requireTransaction(tx);
    requirePhysical(typeof input.key === 'string');
    const key = input.key.trim();
    requirePhysical(key.length > 0 && key.length <= 128);
    const op = input.operation;
    let operation: PhysicalOperation;
    if (op.kind === 'IN')
      operation = {
        kind: 'CREDIT',
        credits: [
          {
            target: {
              productId: op.productId,
              inventoryBatchId: op.batchId,
              state: 'AVAILABLE',
              contextType: null,
              contextId: null,
            },
            quantity: op.quantity,
          },
        ],
      };
    else if (op.kind === 'OUT') {
      requirePhysical(Array.isArray(op.sources));
      const revisions = new Map<string, number>();
      operation = {
        kind: 'DEFINITIVE_OUT',
        debits: op.sources.map((s) => {
          requirePhysical(
            Number.isInteger(s.expectedRevision) && s.expectedRevision >= 0,
          );
          requirePhysical(
            !revisions.has(s.positionId) ||
              revisions.get(s.positionId) === s.expectedRevision,
          );
          revisions.set(s.positionId, s.expectedRevision);
          return {
            sourceId: s.positionId,
            quantity: s.quantity,
            expectedSourceRevision: s.expectedRevision,
          };
        }),
      };
    } else {
      requirePhysical(op.kind === 'COUNT_CORRECTION' && !!input.reason?.trim());
      operation = {
        kind: 'COUNT_CORRECTION',
        sourceId: op.positionId,
        countedQuantity: op.countedQuantity,
        expectedRevision: op.expectedRevision,
      };
    }
    const request = normalizePhysicalRequest({
      companyId: input.companyId,
      actorId: input.actorId,
      reason: input.reason,
      origin: { type: scope, id: 'BUSINESS_HASH', operation: op.kind },
      operation,
    });
    const actor = await tx.user.findFirst({
      where: { id: input.actorId, companyId: input.companyId, isActive: true },
    });
    requirePhysical(
      actor && ['ADMIN', 'MANAGER', 'WAREHOUSE'].includes(actor.role),
      'INVENTORY_TENANT_MISMATCH',
    );
    requirePhysical(
      op.kind !== 'COUNT_CORRECTION' ||
        actor.role === 'ADMIN' ||
        actor.role === 'MANAGER',
    );
    const sourceIds =
      request.operation.kind === 'DEFINITIVE_OUT'
        ? [...new Set(request.operation.debits.map((debit) => debit.sourceId))]
        : request.operation.kind === 'COUNT_CORRECTION'
          ? [request.operation.sourceId]
          : [];

    if (sourceIds.length > 0) {
      const sources = await tx.inventoryPosition.findMany({
        where: {
          companyId: input.companyId,
          id: { in: sourceIds },
        },
      });

      requirePhysical(
        sources.length === sourceIds.length,
        'PHYSICAL_POSITION_NOT_FOUND',
      );

      requirePhysical(
        sources.every(
          (source) =>
            source.companyId === input.companyId &&
            source.state === 'AVAILABLE' &&
            isLegacyPosition(source),
        ),
        'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      );
    }

    const requestHash = physicalRequestHash(request);
    const existing = await tx.idempotencyRecord.findUnique({
      where: {
        companyId_scope_key: { companyId: input.companyId, scope, key },
      },
    });
    if (existing) {
      requirePhysical(
        existing.requestHash === requestHash,
        'PHYSICAL_EFFECT_MISMATCH',
      );
      requirePhysical(existing.resourceId, 'PHYSICAL_EFFECT_CLAIM_CONFLICT');
      const effect = await tx.inventoryPhysicalEffect.findFirstOrThrow({
        where: { id: existing.resourceId, companyId: input.companyId },
        include: { lines: { orderBy: { sequence: 'asc' } } },
      });
      requirePhysical(
        effect.lines.length > 0 && effect.lines.length === effect.lineCount,
        'PHYSICAL_EFFECT_MISMATCH',
      );

      const persistedIds = [
        ...new Set(effect.lines.map((line) => line.positionId)),
      ];

      const persistedPositions = await tx.inventoryPosition.findMany({
        where: {
          companyId: input.companyId,
          id: { in: persistedIds },
        },
      });

      requirePhysical(
        persistedPositions.length === persistedIds.length &&
          persistedPositions.every(
            (position) =>
              position.companyId === input.companyId &&
              isLegacyPosition(position),
          ),
        'PHYSICAL_EFFECT_MISMATCH',
      );

      return { replay: true, effect, projectionDeltas: [] };
    }
    const claim = await tx.idempotencyRecord.create({
      data: { companyId: input.companyId, scope, key, requestHash },
    });
    const result = await this.physical.apply(tx, {
      ...request,
      origin: { ...request.origin, id: randomUUID() },
    });
    requirePhysical(!result.replay);
    await this.projections.apply(tx, input.companyId, result);
    await this.history.write(tx, result);
    await tx.idempotencyRecord.update({
      where: { id: claim.id },
      data: { resourceId: result.effect.id },
    });
    return result;
  }
}
