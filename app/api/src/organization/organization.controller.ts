import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guards';
import { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface';
import {
  CreateOrganizationUnitDto,
  OrganizationNameDto,
} from './dto/organization-unit.dto';
import { OrganizationService } from './organization.service';

@Controller('organization')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.organization.list(req.user.companyId);
  }

  @Post('branches')
  createBranch(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateOrganizationUnitDto,
  ) {
    return this.organization.createBranch(req.user.companyId, dto);
  }

  @Patch('branches/:id')
  renameBranch(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: OrganizationNameDto,
  ) {
    return this.organization.renameBranch(req.user.companyId, id, dto);
  }

  @Post('branches/:id/warehouses')
  createWarehouse(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CreateOrganizationUnitDto,
  ) {
    return this.organization.createWarehouse(req.user.companyId, id, dto);
  }

  @Patch('warehouses/:id')
  renameWarehouse(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: OrganizationNameDto,
  ) {
    return this.organization.renameWarehouse(req.user.companyId, id, dto);
  }

  @Post('warehouses/:id/locations')
  createLocation(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CreateOrganizationUnitDto,
  ) {
    return this.organization.createLocation(req.user.companyId, id, dto);
  }

  @Patch('locations/:id')
  renameLocation(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: OrganizationNameDto,
  ) {
    return this.organization.renameLocation(req.user.companyId, id, dto);
  }
}
