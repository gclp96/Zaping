import { DocumentStatus, Prisma } from '@prisma/client';

import {
  MAX_PHYSICAL_QUANTITY,
  PhysicalRequest,
  requirePhysical,
} from './physical-inventory.contract';

import {
  authorizeLocalizedOutboundSources,
  requireLocalizedOutboundAuthorization,
} from './localized-outbound.authorization';

import { localizedOutboundHash } from './localized-outbound.contract';

import {
  LocalizedSaleSelection,
  assertLocalizedSaleSelectionMatchesItems,
} from './localized-sale-selection';

import {
  SalesPhysicalItem,
  validateSalesItems,
} from './sales-physical-source-resolver';

import { SaleEffectEvidence } from './sales-physical-evidence';

import { requireTransaction } from './inventory-compatibility-projection.service';

const mismatch = 'SALE_PHYSICAL_EFFECT_MISMATCH' as const;

type SaleReplayRoot = {
  id: string;
  companyId: string;
  status: DocumentStatus;
  quoteId: string | null;
  quote: {
    companyId: string;
    status: DocumentStatus;
    convertedToSale: boolean;
  } | null;
  items: SalesPhysicalItem[];
};

export async function assertLocalizedSaleReplay(
  tx: Prisma.TransactionClient,
  companyId: string,
  actorId: string,
  sale: SaleReplayRoot,
  effect: SaleEffectEvidence,
  selection: LocalizedSaleSelection,
): Promise<void> {
  requireTransaction(tx);

  requirePhysical(
    effect.companyId === companyId &&
      effect.kind === 'DEFINITIVE_OUT' &&
      effect.originType === 'SALE' &&
      effect.originId === sale.id &&
      effect.originOperation === 'CONFIRM' &&
      effect.lines.length > 0 &&
      effect.lines.length <= 1000 &&
      effect.lines.length === effect.lineCount,
    mismatch,
  );

  const warehouseId = effect.lines[0].position.warehouseId;

  requirePhysical(warehouseId, mismatch);

  const positions = effect.lines.map((line) => line.position);

  const positionIds = new Set<string>();
  const totals = new Map<string, number>();

  for (const [index, line] of effect.lines.entries()) {
    const position = line.position;

    requirePhysical(
      line.companyId === companyId &&
        line.effectId === effect.id &&
        line.positionId === position.id &&
        position.companyId === companyId &&
        position.warehouseId === warehouseId &&
        position.state === 'AVAILABLE' &&
        position.contextType === null &&
        position.contextId === null &&
        !positionIds.has(position.id) &&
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

    positionIds.add(position.id);

    const total = (totals.get(position.productId) ?? 0) - line.delta;

    requirePhysical(total <= MAX_PHYSICAL_QUANTITY, mismatch);

    totals.set(position.productId, total);
  }

  const historicalRequest: PhysicalRequest = {
    companyId,
    actorId,
    origin: {
      type: 'SALE',
      id: sale.id,
      operation: 'CONFIRM',
    },
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits: effect.lines.map((line) => ({
        sourceId: line.positionId,
        quantity: -line.delta,
        expectedSourceRevision: line.revisionBefore,
      })),
    },
  };

  requirePhysical(
    historicalRequest.operation.kind === 'DEFINITIVE_OUT',
    mismatch,
  );

  // Reauthorize the original sources before returning
  // evidence or reporting differences in valid intent.
  const persistedAuthorization = await authorizeLocalizedOutboundSources(tx, {
    companyId,
    actorId,
    warehouseId,
    mode: 'SALE',
    debits: historicalRequest.operation.debits,
  });

  requireLocalizedOutboundAuthorization(
    tx,
    persistedAuthorization,
    historicalRequest,
    warehouseId,
    positions,
  );

  requirePhysical(
    sale.companyId === companyId &&
      sale.status === 'CONFIRMED' &&
      effect.reason === null &&
      effect.actorId === actorId,
    mismatch,
  );

  if (sale.quoteId !== null) {
    requirePhysical(
      sale.quote?.companyId === companyId &&
        sale.quote.status === 'CONFIRMED' &&
        sale.quote.convertedToSale,
      mismatch,
    );
  } else {
    requirePhysical(sale.quote === null, mismatch);
  }

  validateSalesItems(sale.items);

  requirePhysical(
    totals.size === sale.items.length &&
      sale.items.every((item) => totals.get(item.productId) === item.quantity),
    mismatch,
  );

  const persistedHash = localizedOutboundHash(
    historicalRequest,
    warehouseId,
    positions,
  );

  requirePhysical(persistedHash === effect.requestHash, mismatch);

  requirePhysical(selection.warehouseId === warehouseId, mismatch);

  assertLocalizedSaleSelectionMatchesItems(selection, sale.items);

  const requested: PhysicalRequest = {
    ...historicalRequest,
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits: selection.debits,
    },
  };

  requireLocalizedOutboundAuthorization(
    tx,
    selection.authorization,
    requested,
    warehouseId,
    positions,
  );

  requirePhysical(
    localizedOutboundHash(requested, warehouseId, positions) === persistedHash,
    mismatch,
  );
}
