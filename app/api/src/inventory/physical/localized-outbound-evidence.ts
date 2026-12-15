import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';

import {
  Debit,
  MAX_PHYSICAL_QUANTITY,
  PhysicalRequest,
  normalizePhysicalRequest,
  requirePhysical,
} from './physical-inventory.contract';

import {
  LocalizedOutboundPosition,
  localizedOutboundHash,
} from './localized-outbound.contract';

import {
  LocalizedOutboundAuthorization,
  requireLocalizedOutboundAuthorization,
} from './localized-outbound.authorization';

import { requireTransaction } from './inventory-compatibility-projection.service';

const mismatch = 'PHYSICAL_EFFECT_MISMATCH' as const;

export type LocalizedOutboundInput = {
  request: PhysicalRequest;
  warehouseId: string;
  authorization: LocalizedOutboundAuthorization;
};

export type LocalizedOutboundContext = Readonly<{
  request: PhysicalRequest;
  warehouseId: string;
  requestHash: string;
}>;

type SourceGrant = Readonly<{
  quantity: number;
  revision: number;
  fingerprint: string;
}>;

const contexts = new WeakMap<
  LocalizedOutboundContext,
  {
    tx: Prisma.TransactionClient;
    authorization: LocalizedOutboundAuthorization;
    sources: ReadonlyMap<string, SourceGrant>;
  }
>();

function sourceFingerprint(
  request: PhysicalRequest,
  warehouseId: string,
  debit: Debit,
  position: LocalizedOutboundPosition,
): string {
  return localizedOutboundHash(
    {
      ...request,
      operation: {
        kind: 'DEFINITIVE_OUT',
        debits: [debit],
      },
    },
    warehouseId,
    [position],
  );
}

async function assertSaleOrigin(
  tx: Prisma.TransactionClient,
  request: PhysicalRequest,
  positions: readonly LocalizedOutboundPosition[],
) {
  const [proof] = await tx.$queryRaw<{ current: boolean }[]>(Prisma.sql`
    SELECT
      xmin = pg_current_xact_id()::xid AS current
    FROM "Sale"
    WHERE id = ${request.origin.id}
      AND "companyId" = ${request.companyId}
      AND status = 'CONFIRMED'
  `);

  requirePhysical(proof?.current, mismatch);

  const sale = await tx.sale.findFirst({
    where: {
      id: request.origin.id,
      companyId: request.companyId,
      status: 'CONFIRMED',
    },
    include: {
      items: true,
      quote: {
        select: {
          companyId: true,
          status: true,
          convertedToSale: true,
        },
      },
    },
  });

  requirePhysical(sale, mismatch);

  if (sale.quoteId !== null) {
    requirePhysical(
      sale.quote?.companyId === request.companyId &&
        sale.quote.status === 'CONFIRMED' &&
        sale.quote.convertedToSale,
      mismatch,
    );
  }

  requirePhysical(request.operation.kind === 'DEFINITIVE_OUT', mismatch);

  const byId = new Map(positions.map((position) => [position.id, position]));

  const totals = new Map<string, number>();

  for (const debit of request.operation.debits) {
    const position = byId.get(debit.sourceId);

    requirePhysical(position, mismatch);

    const total = (totals.get(position.productId) ?? 0) + debit.quantity;

    requirePhysical(total <= MAX_PHYSICAL_QUANTITY, 'PHYSICAL_QUANTITY_LIMIT');

    totals.set(position.productId, total);
  }

  requirePhysical(
    sale.items.length > 0 &&
      new Set(sale.items.map((item) => item.productId)).size ===
        sale.items.length &&
      totals.size === sale.items.length &&
      sale.items.every((item) => totals.get(item.productId) === item.quantity),
    mismatch,
  );
}

async function assertManualOrigin(
  tx: Prisma.TransactionClient,
  request: PhysicalRequest,
  warehouseId: string,
  positions: readonly LocalizedOutboundPosition[],
) {
  requirePhysical(request.reason, mismatch);

  const [claim] = await tx.$queryRaw<
    {
      current: boolean;
      requestHash: string;
    }[]
  >(Prisma.sql`
    SELECT
      xmin = pg_current_xact_id()::xid AS current,
      "requestHash"
    FROM "IdempotencyRecord"
    WHERE id = ${request.origin.id}
      AND "companyId" = ${request.companyId}
      AND scope = 'INVENTORY_MANUAL_PHYSICAL_MUTATION'
      AND "resourceId" IS NULL
  `);

  const expected = localizedOutboundHash(
    {
      ...request,
      origin: {
        ...request.origin,
        id: 'BUSINESS_HASH',
      },
    },
    warehouseId,
    positions,
  );

  requirePhysical(claim?.current && claim.requestHash === expected, mismatch);
}

export async function prepareLocalizedOutbound(
  tx: Prisma.TransactionClient,
  input: LocalizedOutboundInput,
): Promise<LocalizedOutboundContext> {
  requireTransaction(tx);

  requirePhysical(
    input.request.operation.kind === 'DEFINITIVE_OUT' &&
      isUUID(input.request.origin.id) &&
      isUUID(input.warehouseId),
    mismatch,
  );

  const warehouseId = input.warehouseId.toLowerCase();

  const request = normalizePhysicalRequest(input.request);

  requirePhysical(request.operation.kind === 'DEFINITIVE_OUT', mismatch);

  const positions = await tx.inventoryPosition.findMany({
    where: {
      companyId: request.companyId,
      id: {
        in: request.operation.debits.map((debit) =>
          debit.sourceId.toLowerCase(),
        ),
      },
    },
  });

  requireLocalizedOutboundAuthorization(
    tx,
    input.authorization,
    input.request,
    warehouseId,
    positions,
  );

  const canonicalRequest = normalizePhysicalRequest({
    ...request,
    operation: {
      kind: 'DEFINITIVE_OUT',
      debits: request.operation.debits.map((debit) => ({
        ...debit,
        sourceId: debit.sourceId.toLowerCase(),
      })),
    },
  });

  requirePhysical(
    canonicalRequest.operation.kind === 'DEFINITIVE_OUT',
    mismatch,
  );

  const requestHash = localizedOutboundHash(
    canonicalRequest,
    warehouseId,
    positions,
  );

  if (
    canonicalRequest.origin.type === 'SALE' &&
    canonicalRequest.origin.operation === 'CONFIRM'
  ) {
    await assertSaleOrigin(tx, canonicalRequest, positions);
  } else {
    requirePhysical(
      canonicalRequest.origin.type === 'INVENTORY_MANUAL_PHYSICAL_MUTATION' &&
        canonicalRequest.origin.operation === 'OUT',
      mismatch,
    );

    await assertManualOrigin(tx, canonicalRequest, warehouseId, positions);
  }

  const byId = new Map(positions.map((position) => [position.id, position]));

  const sources = new Map<string, SourceGrant>();

  for (const debit of canonicalRequest.operation.debits) {
    const position = byId.get(debit.sourceId);

    requirePhysical(
      position && debit.expectedSourceRevision !== undefined,
      mismatch,
    );

    sources.set(
      debit.sourceId,
      Object.freeze({
        quantity: debit.quantity,
        revision: debit.expectedSourceRevision,
        fingerprint: sourceFingerprint(
          canonicalRequest,
          warehouseId,
          debit,
          position,
        ),
      }),
    );
  }

  const context = Object.freeze({
    request: canonicalRequest,
    warehouseId,
    requestHash,
  });

  contexts.set(context, {
    tx,
    authorization: input.authorization,
    sources,
  });

  return context;
}

export function assertLocalizedOutboundSources(
  tx: Prisma.TransactionClient,
  context: LocalizedOutboundContext,
  positions: readonly LocalizedOutboundPosition[],
): void {
  const grant = contexts.get(context);

  requirePhysical(grant && grant.tx === tx, mismatch);

  requireLocalizedOutboundAuthorization(
    tx,
    grant.authorization,
    context.request,
    context.warehouseId,
    positions,
  );

  requirePhysical(
    localizedOutboundHash(context.request, context.warehouseId, positions) ===
      context.requestHash,
    mismatch,
  );
}

export function requireLocalizedOutboundDebit(
  tx: Prisma.TransactionClient,
  context: LocalizedOutboundContext,
  position: LocalizedOutboundPosition & {
    revision: number;
  },
  delta: number,
): void {
  const grant = contexts.get(context);

  requirePhysical(grant && grant.tx === tx, mismatch);

  const source = grant.sources.get(position.id);

  requirePhysical(
    source &&
      position.companyId === context.request.companyId &&
      delta < 0 &&
      delta === -source.quantity,
    mismatch,
  );

  requirePhysical(
    position.revision === source.revision,
    'STALE_INVENTORY_REVISION',
  );

  requirePhysical(
    sourceFingerprint(
      context.request,
      context.warehouseId,
      {
        sourceId: position.id,
        quantity: source.quantity,
        expectedSourceRevision: source.revision,
      },
      position,
    ) === source.fingerprint,
    mismatch,
  );
}
