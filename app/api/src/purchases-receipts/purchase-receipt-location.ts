import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { authorizeBranchInTransaction } from '../branch-access/transactional-branch-authorization';

export type PurchaseReceiptDestination = Readonly<{
  warehouseId: string;
  storageLocationId: string | null;
}>;

export function normalizeReceiptDestination(input: {
  warehouseId?: string | null;
  storageLocationId?: string | null;
}): PurchaseReceiptDestination | null {
  const warehouseId = input.warehouseId;
  const storageLocationId = input.storageLocationId;

  if (warehouseId == null && storageLocationId == null) {
    return null;
  }

  if (
    typeof warehouseId !== 'string' ||
    !isUUID(warehouseId) ||
    (storageLocationId != null &&
      (typeof storageLocationId !== 'string' || !isUUID(storageLocationId)))
  ) {
    throw new BadRequestException('Destino de recepcion invalido');
  }

  return {
    warehouseId: warehouseId.toLowerCase(),
    storageLocationId: storageLocationId?.toLowerCase() ?? null,
  };
}

export type ReceiptDestinationAuthorization = object;

const destinationAuthorizations = new WeakMap<
  ReceiptDestinationAuthorization,
  {
    tx: Prisma.TransactionClient;
    companyId: string;
    actorId: string;
    destination: PurchaseReceiptDestination;
  }
>();

export function isReceiptDestinationAuthorized(
  tx: Prisma.TransactionClient,
  companyId: string,
  actorId: string,
  destination: PurchaseReceiptDestination,
  authorization?: ReceiptDestinationAuthorization,
): boolean {
  const grant = authorization
    ? destinationAuthorizations.get(authorization)
    : undefined;

  return (
    !!grant &&
    grant.tx === tx &&
    grant.companyId === companyId &&
    grant.actorId === actorId &&
    grant.destination.warehouseId === destination.warehouseId &&
    grant.destination.storageLocationId === destination.storageLocationId
  );
}

export async function authorizeReceiptDestination(
  tx: Prisma.TransactionClient,
  companyId: string,
  actorId: string,
  destination: PurchaseReceiptDestination,
): Promise<ReceiptDestinationAuthorization> {
  await authorizeBranchInTransaction(tx, {
    companyId,
    actorId,
    allowedRoles: ['ADMIN', 'MANAGER', 'WAREHOUSE'],
    targets: [
      {
        kind: 'WAREHOUSE',
        id: destination.warehouseId,
        action: 'OPERATE',
      },
      ...(destination.storageLocationId
        ? [
            {
              kind: 'STORAGE_LOCATION' as const,
              id: destination.storageLocationId,
              action: 'OPERATE' as const,
            },
          ]
        : []),
    ],
  });

  if (destination.storageLocationId) {
    const location = await tx.storageLocation.findFirst({
      where: {
        id: destination.storageLocationId,
        companyId,
        warehouseId: destination.warehouseId,
      },
      select: { id: true },
    });

    if (!location) {
      throw new ForbiddenException('Sucursal no autorizada');
    }
  }

  const authorization = Object.freeze({});

  destinationAuthorizations.set(authorization, {
    tx,
    companyId,
    actorId,
    destination: Object.freeze({ ...destination }),
  });

  return authorization;
}
