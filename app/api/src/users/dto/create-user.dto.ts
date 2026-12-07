import { Type } from 'class-transformer';
import { ReplaceBranchAccessDto } from '../../branch-access/dto/replace-branch-access.dto';
import {
  IsObject,
  ValidateIf,
  ValidateNested,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

import { UserRole } from '@prisma/client';

export class CreateUserDto {
  @IsString()
  firstName!: string;

  @IsString()
  lastName!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsEnum(UserRole)
  role!: UserRole;

  @IsOptional()
  @IsBoolean()
  canAdjustPurchaseUnitCost?: boolean;

  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => ReplaceBranchAccessDto)
  branchAccess?: ReplaceBranchAccessDto;
}
