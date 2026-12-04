import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateOrganizationUnitDto,
  OrganizationNameDto,
} from './dto/organization-unit.dto';

@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService) {}

  list(companyId: string) {
    return this.prisma.branch.findMany({
      where: { companyId },
      orderBy: { code: 'asc' },
      include: {
        warehouses: {
          orderBy: { code: 'asc' },
          include: { locations: { orderBy: { code: 'asc' } } },
        },
      },
    });
  }

  private async write<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new ConflictException('El código ya existe en este ámbito');
        }
        if (error.code === 'P2025' || error.code === 'P2003') {
          throw new NotFoundException('Unidad organizacional no encontrada');
        }
      }
      throw error;
    }
  }

  createBranch(companyId: string, dto: CreateOrganizationUnitDto) {
    return this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const branch = await tx.branch.create({
          data: { companyId, code: dto.code, name: dto.name },
        });
        await tx.warehouse.create({
          data: {
            companyId,
            branchId: branch.id,
            code: 'GENERAL',
            name: 'Almacén general',
          },
        });
        return branch;
      }),
    );
  }

  renameBranch(companyId: string, id: string, dto: OrganizationNameDto) {
    return this.write(() =>
      this.prisma.branch.update({
        where: { id_companyId: { id, companyId } },
        data: { name: dto.name },
      }),
    );
  }

  async createWarehouse(
    companyId: string,
    branchId: string,
    dto: CreateOrganizationUnitDto,
  ) {
    const parent = await this.prisma.branch.findUnique({
      where: { id_companyId: { id: branchId, companyId } },
      select: { id: true },
    });
    if (!parent) throw new NotFoundException('Sucursal no encontrada');
    return this.write(() =>
      this.prisma.warehouse.create({
        data: { companyId, branchId, code: dto.code, name: dto.name },
      }),
    );
  }

  renameWarehouse(companyId: string, id: string, dto: OrganizationNameDto) {
    return this.write(() =>
      this.prisma.warehouse.update({
        where: { id_companyId: { id, companyId } },
        data: { name: dto.name },
      }),
    );
  }

  async createLocation(
    companyId: string,
    warehouseId: string,
    dto: CreateOrganizationUnitDto,
  ) {
    const parent = await this.prisma.warehouse.findUnique({
      where: { id_companyId: { id: warehouseId, companyId } },
      select: { id: true },
    });
    if (!parent) throw new NotFoundException('Almacén no encontrado');
    return this.write(() =>
      this.prisma.storageLocation.create({
        data: { companyId, warehouseId, code: dto.code, name: dto.name },
      }),
    );
  }

  renameLocation(companyId: string, id: string, dto: OrganizationNameDto) {
    return this.write(() =>
      this.prisma.storageLocation.update({
        where: { id_companyId: { id, companyId } },
        data: { name: dto.name },
      }),
    );
  }
}
