export type BranchGrant = {
  branchId: string;
  code: string;
  name: string;
  canRead: true;
  canOperate: boolean;
};

export type BranchAccessContext = {
  primaryBranchId: string | null;
  version: number;
  grants: BranchGrant[];
};

export type BranchIdentity = { companyId: string; userId: string };

export type BranchContextState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "unassigned" }
  | {
      status: "ready";
      access: BranchAccessContext;
      selected: BranchGrant;
    };
