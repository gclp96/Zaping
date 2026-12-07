import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-request.interface';
import { PrismaService } from '../prisma/prisma.service';
import { ReplaceBranchAccessDto } from './dto/replace-branch-access.dto';

const accessSelect = {
  id: true,
  primaryBranchId: true,
  branchAccessVersion: true,
  branchAccess: {
    orderBy: { branchId: 'asc' },
    select: {
      branchId: true,
      canRead: true,
      canOperate: true,
      branch: { select: { code: true, name: true } },
    },
  },
} satisfies Prisma.UserSelect;

type AccessRecord = Prisma.UserGetPayload<{ select: typeof accessSelect }>;

function context(record: AccessRecord) {
  const grants = record.primaryBranchId ? record.branchAccess : [];
  return {
    primaryBranchId: record.primaryBranchId,
    version: record.branchAccessVersion,
    grants: grants.map((grant) => ({
      branchId: grant.branchId,
      canRead: grant.canRead,
      canOperate: grant.canOperate,
      code: grant.branch.code,
      name: grant.branch.name,
    })),
  };
}

function snapshot(record: AccessRecord) {
  return {
    primaryBranchId: record.primaryBranchId,
    grants: record.branchAccess.map(({ branchId, canRead, canOperate }) => ({
      branchId,
      canRead,
      canOperate,
    })),
  };
}

export function validateBranchAccess(dto: ReplaceBranchAccessDto): string[] {
  const ids = dto.grants.map((grant) => {
    if (!grant || grant.canRead !== true || typeof grant.canOperate !== 'boolean') {
      throw new BadRequestException('La operación requiere consulta');
    }
    return grant.branchId;
  });
  if (new Set(ids).size !== ids.length) {
    throw new BadRequestException('Sucursales duplicadas');
  }
  if (
    (dto.primaryBranchId === null && ids.length !== 0) ||
    (dto.primaryBranchId !== null && !ids.includes(dto.primaryBranchId))
  ) {
    throw new BadRequestException('La sucursal principal debe ser consultable');
  }
  return ids;
}

@Injectable()
export class BranchAccessService {
  constructor(private readonly prisma: PrismaService) {}

  private async read(
    db: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    activeOnly = false,
  ) {
    const record = await db.user.findFirst({
      where: { id: userId, companyId, ...(activeOnly ? { isActive: true } : {}) },
      select: accessSelect,
    });
    if (!record) throw new NotFoundException('Usuario no encontrado');
    return record;
  }

  async getOwn(user: AuthenticatedUser) {
    return this.prisma.$transaction(
      async (tx) => context(await this.read(tx, user.companyId, user.id, true)),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async getForUser(companyId: string, userId: string) {
    return this.prisma.$transaction(
      async (tx) => context(await this.read(tx, companyId, userId)),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  // Call in addition to the action-specific RBAC check. No ADMIN bypass.
  // Future physical writers must perform this check in their transaction and
  // define locking with grant revocation; current legacy writers are unchanged.
  async requireBranch(
    user: AuthenticatedUser,
    branchId: string,
    action: 'READ' | 'OPERATE',
  ): Promise<void> {
    const own = await this.getOwn(user);
    if (
      !own.grants.some(
        (grant) =>
          grant.branchId === branchId &&
          grant.canRead &&
          (action === 'READ' || grant.canOperate),
      )
    ) {
      throw new ForbiddenException('Sucursal no autorizada');
    }
  }

  async replace(
    actor: AuthenticatedUser,
    userId: string,
    dto: ReplaceBranchAccessDto,
  ) {
    if (actor.role !== UserRole.ADMIN) throw new ForbiddenException();
    return this.prisma.$transaction((tx) =>
      this.replaceInTransaction(tx, actor, userId, dto),
    );
  }

  async replaceInTransaction(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedUser,
    userId: string,
    dto: ReplaceBranchAccessDto,
  ) {
    const companyId = actor.companyId;
    const admin = await tx.user.findFirst({
      where: { id: actor.id, companyId, role: UserRole.ADMIN, isActive: true },
      select: { id: true },
    });
    if (!admin) throw new ForbiddenException();
    const ids = validateBranchAccess(dto);
    const before = await this.read(tx, companyId, userId);

    if (before.branchAccessVersion !== dto.version) {
      throw new ConflictException('Los permisos cambiaron; vuelve a cargar');
    }
    const count = await tx.branch.count({
      where: { companyId, id: { in: ids } },
    });
    if (count !== ids.length) {
      throw new NotFoundException('Sucursal no encontrada');
    }

    const claimed = await tx.user.updateMany({
      where: { id: userId, companyId, branchAccessVersion: dto.version },
      data: {
        primaryBranchId: dto.primaryBranchId,
        branchAccessVersion: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException('Los permisos cambiaron; vuelve a cargar');
    }

    await tx.userBranchAccess.deleteMany({ where: { userId, companyId } });
    if (dto.grants.length) {
      await tx.userBranchAccess.createMany({
        data: dto.grants.map(({ branchId, canRead, canOperate }) => ({
          companyId,
          userId,
          branchId,
          canRead,
          canOperate,
        })),
      });
    }

    const after = await this.read(tx, companyId, userId);
    await tx.userBranchAccessAudit.create({
      data: {
        companyId,
        userId,
        actorId: actor.id,
        revision: after.branchAccessVersion,
        before: snapshot(before),
        after: snapshot(after),
      },
    });
    return context(after);
  }
}
