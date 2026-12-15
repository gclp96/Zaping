import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';

import { authorizeBranchInTransaction } from '../../branch-access/transactional-branch-authorization';

import {
  Debit,
  PhysicalRequest,
  normalizePhysicalRequest,
  requirePhysical,
} from './physical-inventory.contract';

import {
  LocalizedOutboundPosition,
  localizedOutboundHash,
} from './localized-outbound.contract';

import { requireTransaction } from './inventory-compatibility-projection.service';

export type LocalizedOutboundAuthorization = object;

export type LocalizedOutboundSelection = {
  companyId: string;
  actorId: string;
  warehouseId: string;
  mode: 'SALE' | 'MANUAL_OUT';
  debits: readonly Debit[];
  reason?: string;
};

const AUTHORIZATION_ORIGIN = 'AUTHORIZATION_ONLY';

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

const grants = new WeakMap<
  LocalizedOutboundAuthorization,
  {
    tx: Prisma.TransactionClient;
    companyId: string;
    actorId: string;
    digest: string;
  }
>();

function selectionHash(
  request: PhysicalRequest,
  warehouseId: string,
  positions: readonly LocalizedOutboundPosition[],
): string {
  return localizedOutboundHash(
    {
      ...request,
      origin: {
        ...request.origin,
        id: AUTHORIZATION_ORIGIN,
      },
    },
    warehouseId,
    positions,
  );
}

export async function authorizeLocalizedOutboundSources(
  tx: Prisma.TransactionClient,
  input: LocalizedOutboundSelection,
): Promise<LocalizedOutboundAuthorization> {
  requireTransaction(tx);

  requirePhysical(input.mode === 'SALE' || input.mode === 'MANUAL_OUT');

  requirePhysical(isUUID(input.warehouseId));

  const warehouseId = input.warehouseId.toLowerCase();

  requirePhysical(
    isArrayValue(input.debits) &&
      input.debits.length > 0 &&
      input.debits.length <= 1000,
  );

  requirePhysical(
    input.debits.every(
      (debit) =>
        debit &&
        isUUID(debit.sourceId) &&
        debit.expectedSourceRevision !== undefined,
    ),
  );

  const debits = input.debits.map((debit) => ({
    ...debit,
    sourceId: debit.sourceId.toLowerCase(),
  }));

  requirePhysical(
    new Set(debits.map((debit) => debit.sourceId)).size === debits.length,
  );

  if (input.mode === 'MANUAL_OUT') {
    requirePhysical(
      typeof input.reason === 'string' && input.reason.trim().length > 0,
    );
  }

  const request = normalizePhysicalRequest({
    companyId: input.companyId,
    actorId: input.actorId,
    origin: {
      type:
        input.mode === 'SALE' ? 'SALE' : 'INVENTORY_MANUAL_PHYSICAL_MUTATION',
      id: AUTHORIZATION_ORIGIN,
      operation: input.mode === 'SALE' ? 'CONFIRM' : 'OUT',
    },
    reason: input.reason,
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
    select: {
      id: true,
      companyId: true,
      productId: true,
      inventoryBatchId: true,
      warehouseId: true,
      storageLocationId: true,
      expirationDate: true,
      state: true,
      contextType: true,
      contextId: true,
    },
  });

  if (
    positions.length !== debits.length ||
    positions.some(
      (position) =>
        position.companyId !== input.companyId ||
        position.warehouseId !== warehouseId ||
        position.state !== 'AVAILABLE' ||
        position.contextType !== null ||
        position.contextId !== null,
    )
  ) {
    throw new ForbiddenException('Origen de inventario no autorizado');
  }

  const locationIds = [
    ...new Set(
      positions.flatMap((position) =>
        position.storageLocationId ? [position.storageLocationId] : [],
      ),
    ),
  ].sort();

  await authorizeBranchInTransaction(tx, {
    companyId: input.companyId,
    actorId: input.actorId,
    allowedRoles:
      input.mode === 'SALE'
        ? ['ADMIN', 'MANAGER', 'SALES']
        : ['ADMIN', 'MANAGER', 'WAREHOUSE'],
    targets: [
      {
        kind: 'WAREHOUSE',
        id: warehouseId,
        action: 'OPERATE',
      },
      ...locationIds.map((id) => ({
        kind: 'STORAGE_LOCATION' as const,
        id,
        action: 'OPERATE' as const,
      })),
    ],
  });

  const authorization = Object.freeze({});

  grants.set(authorization, {
    tx,
    companyId: input.companyId,
    actorId: input.actorId,
    digest: selectionHash(request, warehouseId, positions),
  });

  return authorization;
}

export function requireLocalizedOutboundAuthorization(
  tx: Prisma.TransactionClient,
  authorization: LocalizedOutboundAuthorization,
  request: PhysicalRequest,
  warehouseId: string,
  positions: readonly LocalizedOutboundPosition[],
): void {
  const grant = grants.get(authorization);

  requirePhysical(
    grant &&
      grant.tx === tx &&
      grant.companyId === request.companyId &&
      grant.actorId === request.actorId,
    'INVENTORY_TENANT_MISMATCH',
  );

  requirePhysical(
    grant.digest === selectionHash(request, warehouseId, positions),
    'PHYSICAL_EFFECT_MISMATCH',
  );
}
