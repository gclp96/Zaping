import { createHash } from 'node:crypto';
import { InventoryPosition } from '@prisma/client';
import { isUUID } from 'class-validator';
import {
  normalizePhysicalRequest,
  normalizePositionKey,
  PhysicalRequest,
  positionIdentity,
  requirePhysical,
} from './physical-inventory.contract';
import { storedExpirationDay } from './physical-expiration-policy';

export type LocalizedOutboundPosition = Pick<
  InventoryPosition,
  | 'id'
  | 'companyId'
  | 'productId'
  | 'inventoryBatchId'
  | 'warehouseId'
  | 'storageLocationId'
  | 'expirationDate'
  | 'state'
  | 'contextType'
  | 'contextId'
>;

export function localizedOutboundHash(
  input: PhysicalRequest,
  warehouseId: string,
  positions: readonly LocalizedOutboundPosition[],
): string {
  const mismatch = 'PHYSICAL_EFFECT_MISMATCH' as const;

  requirePhysical(isUUID(warehouseId), mismatch);
  warehouseId = warehouseId.toLowerCase();

  requirePhysical(input.operation.kind === 'DEFINITIVE_OUT', mismatch);

  const sale =
    input.origin.type === 'SALE' && input.origin.operation === 'CONFIRM';

  const manual =
    input.origin.type === 'INVENTORY_MANUAL_PHYSICAL_MUTATION' &&
    input.origin.operation === 'OUT';

  requirePhysical(sale || manual, mismatch);

  const rawDebits = input.operation.debits;

  requirePhysical(
    Array.isArray(rawDebits) &&
      rawDebits.length > 0 &&
      rawDebits.every(
        (debit) =>
          debit &&
          isUUID(debit.sourceId) &&
          debit.expectedSourceRevision !== undefined,
      ),
    mismatch,
  );

  const debits = rawDebits.map((debit) => ({
    ...debit,
    sourceId: debit.sourceId.toLowerCase(),
  }));

  requirePhysical(
    new Set(debits.map((debit) => debit.sourceId)).size === debits.length,
    mismatch,
  );

  const request = normalizePhysicalRequest({
    ...input,
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits,
    },
  });

  requirePhysical(request.operation.kind === 'DEFINITIVE_OUT', mismatch);

  if (manual) {
    requirePhysical(request.reason, mismatch);
  }

  const byId = new Map(positions.map((position) => [position.id, position]));

  requirePhysical(
    byId.size === positions.length &&
      byId.size === request.operation.debits.length,
    mismatch,
  );

  const sources = request.operation.debits.map((debit) => {
    const position = byId.get(debit.sourceId);

    requirePhysical(
      position &&
        position.companyId === request.companyId &&
        position.warehouseId === warehouseId &&
        position.state === 'AVAILABLE' &&
        position.contextType === null &&
        position.contextId === null,
      mismatch,
    );

    const identity = positionIdentity(
      normalizePositionKey({
        productId: position.productId,
        inventoryBatchId: position.inventoryBatchId,
        warehouseId,
        storageLocationId: position.storageLocationId,
        expirationDate: storedExpirationDay(position.expirationDate),
        state: 'AVAILABLE',
        contextType: null,
        contextId: null,
      }),
    );

    return {
      positionId: debit.sourceId,
      quantity: debit.quantity,
      expectedRevision: debit.expectedSourceRevision,
      identity,
    };
  });

  sources.sort((a, b) =>
    a.positionId < b.positionId ? -1 : a.positionId > b.positionId ? 1 : 0,
  );

  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 2,
        intent: 'LOCALIZED_DEFINITIVE_OUT',
        companyId: request.companyId,
        origin: request.origin,
        warehouseId,
        reason: request.reason ?? null,
        sources,
      }),
    )
    .digest('hex');
}
