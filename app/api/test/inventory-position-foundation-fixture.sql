-- INV-V2-04: Historical V1 upgrade fixture.
-- Execute only against the isolated 64-migration baseline.

\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'zaping_inv_v2_04_test'
       OR current_user <> 'zaping_inv_v2_04' THEN
        RAISE EXCEPTION 'Unsafe fixture database';
    END IF;

    IF (SELECT count(*) FROM "_prisma_migrations"
        WHERE finished_at IS NOT NULL
          AND rolled_back_at IS NULL) <> 64 THEN
        RAISE EXCEPTION 'Unexpected migration baseline';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "_prisma_migrations"
        WHERE finished_at IS NULL
          AND rolled_back_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Failed migration detected';
    END IF;

    IF EXISTS (SELECT 1 FROM "Company") THEN
        RAISE EXCEPTION 'Expected empty fixture database';
    END IF;
END;
$$;

INSERT INTO "Company" (
    id, name, rfc, "updatedAt"
) VALUES (
    '04000000-0000-4000-8000-000000000001',
    'INV-V2-04 Upgrade Fixture',
    'INV0400000001',
    CURRENT_TIMESTAMP
);

INSERT INTO "User" (
    id, "companyId", "firstName", "lastName",
    email, "passwordHash", role, "updatedAt"
) VALUES (
    '04000000-0000-4000-8000-000000000002',
    '04000000-0000-4000-8000-000000000001',
    'Fixture', 'INV-V2-04',
    'inv-v2-04@example.invalid',
    'not-a-login',
    'ADMIN',
    CURRENT_TIMESTAMP
);

INSERT INTO "Product" (
    id, "companyId", sku, name, stock, "updatedAt"
) VALUES (
    '04000000-0000-4000-8000-000000000003',
    '04000000-0000-4000-8000-000000000001',
    'INV-V2-04-FIXTURE',
    'Physical Upgrade Fixture',
    10,
    CURRENT_TIMESTAMP
);

INSERT INTO "InventoryBatch" (
    id, "companyId", "productId", "lotNumber",
    "initialQuantity", "availableQuantity", "updatedAt"
) VALUES (
    '04000000-0000-4000-8000-000000000004',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000003',
    'INV-V2-04-LOT',
    0, 0, CURRENT_TIMESTAMP
);

INSERT INTO "InventoryPosition" (
    id, "companyId", "productId",
    "inventoryBatchId", "expirationDate",
    state, "contextType", "contextId",
    quantity, revision, "updatedAt"
) VALUES
(
    '04000000-0000-4000-8000-000000000005',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000003',
    NULL, NULL, 'AVAILABLE', NULL, NULL,
    6, 2, CURRENT_TIMESTAMP
),
(
    '04000000-0000-4000-8000-000000000006',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000003',
    NULL, NULL, 'CUSTODY',
    'TEST_HANDOFF', 'inv-v2-04-upgrade',
    4, 1, CURRENT_TIMESTAMP
),
(
    '04000000-0000-4000-8000-000000000007',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000003',
    NULL, DATE '2028-08-15',
    'AVAILABLE', NULL, NULL,
    0, 0, CURRENT_TIMESTAMP
),
(
    '04000000-0000-4000-8000-000000000008',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000003',
    '04000000-0000-4000-8000-000000000004',
    NULL, 'AVAILABLE', NULL, NULL,
    0, 0, CURRENT_TIMESTAMP
);

INSERT INTO "InventoryPhysicalEffect" (
    id, "companyId", "originType", "originId",
    "originOperation", kind, "requestHash",
    "lineCount", "actorId"
) VALUES
(
    '04000000-0000-4000-8000-000000000009',
    '04000000-0000-4000-8000-000000000001',
    'INV_V2_04_TEST', 'upgrade-credit',
    'CREDIT', 'CREDIT',
    '9ece6dce4fd11c0b84c6e654f9934e077e4d42572937579292b79fd8a571ffb5',
    1,
    '04000000-0000-4000-8000-000000000002'
),
(
    '04000000-0000-4000-8000-00000000000a',
    '04000000-0000-4000-8000-000000000001',
    'INV_V2_04_TEST', 'upgrade-transfer',
    'TRANSFER', 'TRANSFER',
    '631828e66b29e3e97fc81320bc960f96b5380657e44f3e5dcb9ecd78a0ba88d8',
    2,
    '04000000-0000-4000-8000-000000000002'
);

INSERT INTO "InventoryPhysicalEffectLine" (
    id, "companyId", "effectId", "positionId",
    sequence, delta,
    "quantityBefore", "quantityAfter",
    "revisionBefore", "revisionAfter"
) VALUES
(
    '04000000-0000-4000-8000-00000000000b',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-000000000009',
    '04000000-0000-4000-8000-000000000005',
    1, 10, 0, 10, 0, 1
),
(
    '04000000-0000-4000-8000-00000000000c',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-00000000000a',
    '04000000-0000-4000-8000-000000000005',
    1, -4, 10, 6, 1, 2
),
(
    '04000000-0000-4000-8000-00000000000d',
    '04000000-0000-4000-8000-000000000001',
    '04000000-0000-4000-8000-00000000000a',
    '04000000-0000-4000-8000-000000000006',
    2, 4, 0, 4, 0, 1
);

COMMIT;