import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OrganizationService } from './organization.service';

describe('OrganizationService', () => {
  const companyId = 'company-1';
  const dto = { code: 'A01', name: 'Área A' };
  const branch = {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
  const warehouse = {
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
  const storageLocation = {
    create: jest.fn(),
    update: jest.fn(),
  };
  const models = { branch, warehouse, storageLocation };
  const transaction = jest.fn(
    (callback: (tx: typeof models) => unknown) => callback(models),
  );
  const service = new OrganizationService({
    ...models,
    $transaction: transaction,
  } as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('scopes the organization list to the authenticated company', async () => {
    branch.findMany.mockResolvedValue([]);
    await expect(service.list(companyId)).resolves.toEqual([]);
    expect(branch.findMany).toHaveBeenCalledWith({
      where: { companyId },
      orderBy: { code: 'asc' },
      include: {
        warehouses: {
          orderBy: { code: 'asc' },
          include: { locations: { orderBy: { code: 'asc' } } },
        },
      },
    });
  });

  it('creates a branch and its default warehouse in one transaction', async () => {
    branch.create.mockResolvedValue({ id: 'branch-1' });
    warehouse.create.mockResolvedValue({ id: 'warehouse-1' });
    await expect(service.createBranch(companyId, dto)).resolves.toEqual({
      id: 'branch-1',
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(branch.create).toHaveBeenCalledWith({
      data: { companyId, ...dto },
    });
    expect(warehouse.create).toHaveBeenCalledWith({
      data: {
        companyId,
        branchId: 'branch-1',
        code: 'GENERAL',
        name: 'Almacén general',
      },
    });
  });

  it('rejects a warehouse parent outside the authenticated company', async () => {
    branch.findUnique.mockResolvedValue(null);
    await expect(
      service.createWarehouse(companyId, 'foreign-branch', dto),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(branch.findUnique).toHaveBeenCalledWith({
      where: { id_companyId: { id: 'foreign-branch', companyId } },
      select: { id: true },
    });
    expect(warehouse.create).not.toHaveBeenCalled();
  });

  it('rejects a storage location parent outside the authenticated company', async () => {
    warehouse.findUnique.mockResolvedValue(null);
    await expect(
      service.createLocation(companyId, 'foreign-warehouse', dto),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(warehouse.findUnique).toHaveBeenCalledWith({
      where: { id_companyId: { id: 'foreign-warehouse', companyId } },
      select: { id: true },
    });
    expect(storageLocation.create).not.toHaveBeenCalled();
  });

  it('scopes all rename operations and does not edit parent or code', async () => {
    const patch = { name: 'Nuevo nombre' };
    await service.renameBranch(companyId, 'branch-1', patch);
    await service.renameWarehouse(companyId, 'warehouse-1', patch);
    await service.renameLocation(companyId, 'location-1', patch);
    expect(branch.update).toHaveBeenCalledWith({
      where: { id_companyId: { id: 'branch-1', companyId } },
      data: patch,
    });
    expect(warehouse.update).toHaveBeenCalledWith({
      where: { id_companyId: { id: 'warehouse-1', companyId } },
      data: patch,
    });
    expect(storageLocation.update).toHaveBeenCalledWith({
      where: { id_companyId: { id: 'location-1', companyId } },
      data: patch,
    });
  });
});
