import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import {
  OwnBranchAccessController,
  UserBranchAccessController,
} from './branch-access.controller';
import { BranchAccessService } from './branch-access.service';

@Module({
  imports: [PrismaModule],
  controllers: [UserBranchAccessController, OwnBranchAccessController],
  providers: [BranchAccessService],
  exports: [BranchAccessService],
})
export class BranchAccessModule {}
