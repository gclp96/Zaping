import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { isUUID } from 'class-validator';

const resourceKinds = ['BRANCH', 'WAREHOUSE', 'STORAGE_LOCATION'] as const;
type ResourceKind = (typeof resourceKinds)[number];

type Target = Readonly<{
  kind: ResourceKind;
  id: string;
  action: 'READ' | 'OPERATE';
}>;

export type TransactionalBranchAuthorizationRequest = Readonly<{
  companyId: string;
  actorId: string;
  allowedRoles: readonly UserRole[];
  targets: readonly Target[];
}>;

function isId(value: unknown): value is string {
  return typeof value === 'string' && isUUID(value);
}

function isNonemptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function validateTargets(request: TransactionalBranchAuthorizationRequest) {
  if (
    !request ||
    !isId(request.companyId) ||
    !isId(request.actorId) ||
    !isNonemptyArray(request.allowedRoles) ||
    !isNonemptyArray(request.targets)
  ) {
    throw new BadRequestException('Invalid branch authorization request');
  }
  for (const role of request.allowedRoles) {
    if (!Object.values(UserRole).includes(role)) {
      throw new BadRequestException('Invalid branch authorization role');
    }
  }

  const unique = new Map<string, Target>();
  for (const target of request.targets) {
    if (
      !target ||
      !resourceKinds.includes(target.kind) ||
      !isId(target.id) ||
      (target.action !== 'READ' && target.action !== 'OPERATE')
    ) {
      throw new BadRequestException('Invalid branch authorization target');
    }
    const key = `${target.kind}:${target.id}`;
    if (!unique.has(key) || target.action === 'OPERATE') {
      unique.set(key, {
        kind: target.kind,
        id: target.id,
        action: target.action,
      });
    }
  }
  return unique.values();
}

async function resolveBranch(
  tx: Prisma.TransactionClient,
  companyId: string,
  target: Target,
): Promise<string | undefined> {
  const where = { id: target.id, companyId };
  switch (target.kind) {
    case 'BRANCH':
      return (await tx.branch.findFirst({ where, select: { id: true } }))?.id;
    case 'WAREHOUSE':
      return (
        await tx.warehouse.findFirst({ where, select: { branchId: true } })
      )?.branchId;
    case 'STORAGE_LOCATION':
      return (
        await tx.storageLocation.findFirst({
          where,
          select: { warehouse: { select: { branchId: true } } },
        })
      )?.warehouse.branchId;
  }
}

/**
 * Call with authenticated tenant/actor and server-selected roles. The caller
 * acquires the Company Authority Fence when applicable before this function,
 * then takes business and Product / Batch / InventoryPosition locks afterward.
 * This function does not verify those caller-owned ordering prerequisites.
 * Authorize afresh on retries and before returning localized replay results.
 * Never retain the decision beyond this transaction.
 * Propagate authorization failures so the business transaction aborts.
 *
 * Grant writers must update the actor User row before changing grants, as
 * branchAccessVersion CAS does today. Resource parents are stable under
 * supported organization writers. Uncoordinated SQL grant edits or reparenting
 * and transactional JWT authVersion revocation are outside this contract.
 */
export async function authorizeBranchInTransaction(
  tx: Prisma.TransactionClient,
  request: TransactionalBranchAuthorizationRequest,
): Promise<void> {
  if (
    !tx ||
    typeof tx !== 'object' ||
    '$transaction' in tx ||
    typeof tx.$queryRaw !== 'function'
  ) {
    throw new BadRequestException(
      'Branch authorization requires a transaction',
    );
  }
  const targets = validateTargets(request);
  const { companyId, actorId } = request;
  const roles = new Set(request.allowedRoles);
  const [settings] = await tx.$queryRaw<{ isolation: string }[]>(
    Prisma.sql`SELECT current_setting('transaction_isolation') AS isolation`,
  );
  if (settings?.isolation !== 'read committed') {
    throw new BadRequestException(
      'Branch authorization requires ReadCommitted',
    );
  }

  const [actor] = await tx.$queryRaw<
    { isActive: boolean; role: UserRole; primaryBranchId: string | null }[]
  >(Prisma.sql`
    SELECT "isActive", role, "primaryBranchId"
    FROM "User"
    WHERE id = ${actorId} AND "companyId" = ${companyId}
    FOR SHARE
  `);
  if (!actor?.isActive || !roles.has(actor.role) || !actor.primaryBranchId) {
    throw new ForbiddenException('Sucursal no autorizada');
  }

  // Read in a new statement so its snapshot follows any wait on the actor lock.
  const grants = await tx.userBranchAccess.findMany({
    where: { userId: actorId, companyId },
    select: { branchId: true, canRead: true, canOperate: true },
  });
  const byBranch = new Map(grants.map((grant) => [grant.branchId, grant]));
  if (!byBranch.get(actor.primaryBranchId)?.canRead) {
    throw new ForbiddenException('Sucursal no autorizada');
  }
  for (const target of targets) {
    const branchId = await resolveBranch(tx, companyId, target);
    const grant = branchId ? byBranch.get(branchId) : undefined;
    if (!grant?.canRead || (target.action === 'OPERATE' && !grant.canOperate)) {
      throw new ForbiddenException('Sucursal no autorizada');
    }
  }
}
