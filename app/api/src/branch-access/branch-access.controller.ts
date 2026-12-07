import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guards';
import { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface';
import { BranchAccessService } from './branch-access.service';
import { ReplaceBranchAccessDto } from './dto/replace-branch-access.dto';

@Controller('users/:id/branch-access')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class UserBranchAccessController {
  constructor(private readonly access: BranchAccessService) {}

  @Get()
  get(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.access.getForUser(req.user.companyId, id);
  }

  @Patch()
  replace(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: ReplaceBranchAccessDto,
  ) {
    return this.access.replace(req.user, id, dto);
  }
}

@Controller('branch-access')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.WAREHOUSE)
export class OwnBranchAccessController {
  constructor(private readonly access: BranchAccessService) {}

  @Get('me')
  getOwn(@Req() req: AuthenticatedRequest) {
    return this.access.getOwn(req.user);
  }
}
