import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BranchAccessService,
  validateBranchAccess,
} from './branch-access.service';
import { ReplaceBranchAccessDto } from './dto/replace-branch-access.dto';

describe('BranchAccessService', () => {
  const actor = {
    id: 'user-1',
    companyId: 'company-1',
    role: UserRole.WAREHOUSE,
    email: 'warehouse@example.test',
    firstName: 'Warehouse',
    lastName: 'QA',
  };
  const dto: ReplaceBranchAccessDto = {
    version: 0,
    primaryBranchId: 'branch-1',
    grants: [{ branchId: 'branch-1', canRead: true, canOperate: false }],
  };

  it('rejects a primary branch without read access and duplicate grants', () => {
    expect(() =>
      validateBranchAccess({ ...dto, primaryBranchId: 'branch-2' }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateBranchAccess({ ...dto, grants: [...dto.grants, ...dto.grants] }),
    ).toThrow(BadRequestException);
  });

  it('rejects operating without consultation', () => {
    expect(() =>
      validateBranchAccess({
        ...dto,
        grants: [
          { branchId: 'branch-1', canRead: false, canOperate: true } as never,
        ],
      }),
    ).toThrow(BadRequestException);
  });

  it('does not bypass branch access even for ADMIN', async () => {
    const service = new BranchAccessService({} as PrismaService);
    jest.spyOn(service, 'getOwn').mockResolvedValue({
      version: 1,
      primaryBranchId: 'branch-1',
      grants: [
        {
          branchId: 'branch-1',
          canRead: true,
          canOperate: false,
          code: 'PRINCIPAL',
          name: 'Principal',
        },
      ],
    });
    await expect(
      service.requireBranch(actor, 'branch-1', 'READ'),
    ).resolves.toBeUndefined();
    await expect(
      service.requireBranch(actor, 'branch-1', 'OPERATE'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.requireBranch(
        { ...actor, role: UserRole.ADMIN },
        'branch-2',
        'READ',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects non-admin replacements before any database access', async () => {
    const service = new BranchAccessService({} as PrismaService);
    await expect(service.replace(actor, actor.id, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
