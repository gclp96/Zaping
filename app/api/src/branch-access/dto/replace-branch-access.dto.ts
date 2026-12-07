import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsInt,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class BranchGrantDto {
  @IsUUID()
  branchId!: string;

  @Equals(true)
  canRead!: true;

  @IsBoolean()
  canOperate!: boolean;
}

export class ReplaceBranchAccessDto {
  @IsInt()
  @Min(0)
  @Max(2147483646)
  version!: number;

  @ValidateIf((_object: unknown, value: unknown) => value !== null)
  @IsUUID()
  primaryBranchId!: string | null;

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => BranchGrantDto)
  grants!: BranchGrantDto[];
}
