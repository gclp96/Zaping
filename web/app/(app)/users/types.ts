import type { UserRole } from "@/app/auth-session";

export type { UserRole };

export type User = {
  id: string;
  companyId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  canAdjustPurchaseUnitCost?: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreateUserPayload = {
  branchAccess?: BranchAccessPayload;
  canAdjustPurchaseUnitCost?: boolean;
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
  password: string;
};

export type UpdateUserPayload = {
  canAdjustPurchaseUnitCost?: boolean;
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
};

export type BranchOption = { id: string; code: string; name: string };

export type BranchAccessPayload = {
  version: number;
  primaryBranchId: string | null;
  grants: { branchId: string; canRead: true; canOperate: boolean }[];
};
