-- Branch access configuration only; no stock allocation or legacy permission changes.
ALTER TABLE "User" ADD COLUMN "primaryBranchId" TEXT,
  ADD COLUMN "branchAccessVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD CONSTRAINT "User_branchAccessVersion_check"
  CHECK ("branchAccessVersion" >= 0);
ALTER TABLE "User" ADD CONSTRAINT "User_primaryBranchId_companyId_fkey"
  FOREIGN KEY ("primaryBranchId", "companyId") REFERENCES "Branch"("id", "companyId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "UserBranchAccess" (
  "userId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "canRead" BOOLEAN NOT NULL DEFAULT true,
  "canOperate" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "UserBranchAccess_pkey" PRIMARY KEY ("userId", "companyId", "branchId"),
  CONSTRAINT "UserBranchAccess_read_check" CHECK ("canRead"),
  CONSTRAINT "UserBranchAccess_userId_companyId_fkey"
    FOREIGN KEY ("userId", "companyId") REFERENCES "User"("id", "companyId")
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "UserBranchAccess_branchId_companyId_fkey"
    FOREIGN KEY ("branchId", "companyId") REFERENCES "Branch"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "UserBranchAccess_companyId_branchId_idx" ON "UserBranchAccess"("companyId", "branchId");

CREATE TABLE "UserBranchAccessAudit" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "before" JSONB NOT NULL,
  "after" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserBranchAccessAudit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserBranchAccessAudit_userId_companyId_fkey"
    FOREIGN KEY ("userId", "companyId") REFERENCES "User"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "UserBranchAccessAudit_actorId_companyId_fkey"
    FOREIGN KEY ("actorId", "companyId") REFERENCES "User"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "UserBranchAccessAudit_userId_companyId_revision_key" ON "UserBranchAccessAudit"("userId", "companyId", "revision");
CREATE INDEX "UserBranchAccessAudit_companyId_actorId_idx" ON "UserBranchAccessAudit"("companyId", "actorId");

-- A readable grant is represented by a row; no row means no access.
-- Preserve users without a canonical default branch as explicitly unconfigured.
UPDATE "User" u SET "primaryBranchId" = b.id
FROM "Branch" b WHERE b."companyId" = u."companyId" AND b.code = 'PRINCIPAL';
INSERT INTO "UserBranchAccess" ("userId", "companyId", "branchId", "canRead", "canOperate")
SELECT id, "companyId", "primaryBranchId", true, true FROM "User"
WHERE "primaryBranchId" IS NOT NULL;

-- Deferred constraint allows replacing the primary and its grants atomically.
-- PostgreSQL-specific invariant intentionally maintained in SQL rather than a second Prisma relation.
ALTER TABLE "User" ADD CONSTRAINT "User_primary_branch_access_fkey"
  FOREIGN KEY ("id", "companyId", "primaryBranchId")
  REFERENCES "UserBranchAccess"("userId", "companyId", "branchId")
  DEFERRABLE INITIALLY DEFERRED;

-- Default initialization covers registration, UsersService.create and direct user fixtures.
-- A direct company fixture with no PRINCIPAL remains unconfigured, never guessed.
CREATE FUNCTION initialize_user_primary_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."primaryBranchId" IS NULL THEN
    SELECT id INTO NEW."primaryBranchId" FROM "Branch"
    WHERE "companyId" = NEW."companyId" AND code = 'PRINCIPAL';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER user_primary_branch_before_insert
BEFORE INSERT ON "User" FOR EACH ROW EXECUTE FUNCTION initialize_user_primary_branch();

CREATE FUNCTION initialize_user_branch_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."primaryBranchId" IS NOT NULL THEN
    INSERT INTO "UserBranchAccess" ("userId", "companyId", "branchId", "canRead", "canOperate")
    VALUES (NEW.id, NEW."companyId", NEW."primaryBranchId", true, true);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER user_branch_grant_after_insert
AFTER INSERT ON "User" FOR EACH ROW EXECUTE FUNCTION initialize_user_branch_grant();

CREATE FUNCTION prevent_user_branch_access_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'UserBranchAccessAudit is append-only';
END;
$$;
CREATE TRIGGER user_branch_access_audit_immutable
BEFORE UPDATE OR DELETE ON "UserBranchAccessAudit"
FOR EACH ROW EXECUTE FUNCTION prevent_user_branch_access_audit_mutation();
