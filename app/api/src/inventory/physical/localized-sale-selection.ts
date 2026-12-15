import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';

import {
  Debit,
  MAX_PHYSICAL_QUANTITY,
  PhysicalRequest,
  requirePhysical,
} from './physical-inventory.contract';

import {
  authorizeLocalizedOutboundSources,
  requireLocalizedOutboundAuthorization,
  LocalizedOutboundAuthorization,
} from './localized-outbound.authorization';

import {
  SalesPhysicalItem,
  validateSalesItems,
} from './sales-physical-source-resolver';

export type LocalizedSaleOutboundInput = {
  warehouseId: string;
  allocations: {
    productId: string;
    sources: {
      positionId: string;
      quantity: number;
      expectedRevision: number;
    }[];
  }[];
};

export type LocalizedSaleSelection = {
  warehouseId: string;
  debits: Debit[];
  productTotals: ReadonlyMap<string, number>;
  authorization: LocalizedOutboundAuthorization;
};

const invalid = 'SALE_PHYSICAL_SOURCE_INVALID' as const;

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

export async function authorizeLocalizedSaleSelection(
  tx: Prisma.TransactionClient,
  companyId: string,
  actorId: string,
  input: LocalizedSaleOutboundInput,
): Promise<LocalizedSaleSelection> {
  requirePhysical(
    input &&
      isUUID(input.warehouseId) &&
      isArrayValue(input.allocations) &&
      input.allocations.length > 0 &&
      input.allocations.length <= 1000,
    invalid,
  );

  const warehouseId = input.warehouseId.toLowerCase();

  const debits: Debit[] = [];
  const productTotals = new Map<string, number>();
  const productBySource = new Map<string, string>();

  for (const allocation of input.allocations) {
    requirePhysical(
      allocation &&
        isUUID(allocation.productId) &&
        isArrayValue(allocation.sources) &&
        allocation.sources.length > 0 &&
        allocation.sources.length <= 1000,
      invalid,
    );

    const productId = allocation.productId.toLowerCase();

    requirePhysical(!productTotals.has(productId), invalid);

    let total = 0;

    for (const source of allocation.sources) {
      requirePhysical(
        source &&
          isUUID(source.positionId) &&
          Number.isInteger(source.quantity) &&
          source.quantity > 0 &&
          source.quantity <= MAX_PHYSICAL_QUANTITY &&
          Number.isInteger(source.expectedRevision) &&
          source.expectedRevision >= 0 &&
          source.expectedRevision <= MAX_PHYSICAL_QUANTITY,
        invalid,
      );

      const sourceId = source.positionId.toLowerCase();

      requirePhysical(!productBySource.has(sourceId), invalid);

      productBySource.set(sourceId, productId);

      total += source.quantity;

      requirePhysical(
        total <= MAX_PHYSICAL_QUANTITY,
        'PHYSICAL_QUANTITY_LIMIT',
      );

      debits.push({
        sourceId,
        quantity: source.quantity,
        expectedSourceRevision: source.expectedRevision,
      });

      requirePhysical(debits.length <= 1000, invalid);
    }

    productTotals.set(productId, total);
  }

  debits.sort((a, b) =>
    a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0,
  );

  const authorization = await authorizeLocalizedOutboundSources(tx, {
    companyId,
    actorId,
    warehouseId,
    mode: 'SALE',
    debits,
  });

  const positions = await tx.inventoryPosition.findMany({
    where: {
      companyId,
      id: {
        in: debits.map((debit) => debit.sourceId),
      },
    },
  });

  const request: PhysicalRequest = {
    companyId,
    actorId,
    origin: {
      type: 'SALE',
      id: 'AUTHORIZATION_ONLY',
      operation: 'CONFIRM',
    },
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits,
    },
  };

  requireLocalizedOutboundAuthorization(
    tx,
    authorization,
    request,
    warehouseId,
    positions,
  );

  requirePhysical(
    positions.length === debits.length &&
      positions.every(
        (position) => productBySource.get(position.id) === position.productId,
      ),
    invalid,
  );

  return {
    warehouseId,
    debits,
    productTotals,
    authorization,
  };
}

export function assertLocalizedSaleSelectionMatchesItems(
  selection: LocalizedSaleSelection,
  items: SalesPhysicalItem[],
): void {
  validateSalesItems(items);

  requirePhysical(
    selection.productTotals.size === items.length &&
      items.every(
        (item) => selection.productTotals.get(item.productId) === item.quantity,
      ),
    invalid,
  );
}
