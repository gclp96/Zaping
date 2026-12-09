-- INV-V2-04: PostgreSQL physical position foundation tests.
-- Dedicated disposable database only.
\set ON_ERROR_STOP on
\pset pager off

BEGIN;

-- Safety gate.
DO $$
BEGIN
    IF current_database() <> 'zaping_inv_v2_04_test'
       OR current_user <> 'zaping_inv_v2_04' THEN
        RAISE EXCEPTION 'Unsafe database target';
    END IF;

    IF (SELECT count(*) FROM "_prisma_migrations"
        WHERE finished_at IS NOT NULL
          AND rolled_back_at IS NULL) <> 65 THEN
        RAISE EXCEPTION 'Unexpected migration baseline';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public."InventoryPosition"'::regclass
          AND conname = 'InventoryPosition_location_activation_check'
          AND convalidated
    ) THEN
        RAISE EXCEPTION 'Activation barrier missing';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "InventoryPosition"
        WHERE "warehouseId" IS NOT NULL
           OR "storageLocationId" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Unexpected localized positions';
    END IF;

    RAISE NOTICE 'PASS: database safety gate';
END;
$$;

-- Synthetic organizational fixtures.

INSERT INTO "Company" (id, name, rfc, "updatedAt")
VALUES
    ('iv204-a', 'INV204 Test A', 'IV204SQLTESTA', now()),
    ('iv204-b', 'INV204 Test B', 'IV204SQLTESTB', now());

INSERT INTO "Branch" (
    id, "companyId", code, name, "updatedAt"
)
VALUES
    ('iv204-ba', 'iv204-a', 'A', 'Branch A', now()),
    ('iv204-bb', 'iv204-b', 'B', 'Branch B', now());

INSERT INTO "Warehouse" (
    id, "companyId", "branchId", code, name, "updatedAt"
)
VALUES
    ('iv204-w1', 'iv204-a', 'iv204-ba', 'W1', 'Warehouse 1', now()),
    ('iv204-w2', 'iv204-a', 'iv204-ba', 'W2', 'Warehouse 2', now()),
    ('iv204-wf', 'iv204-b', 'iv204-bb', 'WF', 'Foreign Warehouse', now());

INSERT INTO "StorageLocation" (
    id, "companyId", "warehouseId", code, name, "updatedAt"
)
VALUES
    ('iv204-l1', 'iv204-a', 'iv204-w1', 'L1', 'Location 1', now()),
    ('iv204-l2', 'iv204-a', 'iv204-w1', 'L2', 'Location 2', now()),
    ('iv204-lf', 'iv204-b', 'iv204-wf', 'LF', 'Foreign Location', now());

INSERT INTO "Product" (
    id, "companyId", sku, name, "updatedAt"
)
VALUES (
    'iv204-product', 'iv204-a',
    'IV204-TEST', 'Foundation Test Product', now()
);

INSERT INTO "InventoryBatch" (
    id, "companyId", "productId",
    "lotNumber", "updatedAt"
)
VALUES (
    'iv204-batch', 'iv204-a',
    'iv204-product', 'IV204-LOT', now()
);

-- Test helper: insert a zero-balance position.

CREATE FUNCTION pg_temp.add_position(
    p_batch text DEFAULT NULL,
    p_day date DEFAULT NULL,
    p_wh text DEFAULT NULL,
    p_loc text DEFAULT NULL,
    p_state text DEFAULT 'AVAILABLE'
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
    new_id text := gen_random_uuid()::text;
BEGIN
    INSERT INTO "InventoryPosition" (
        id, "companyId", "productId",
        "inventoryBatchId", "expirationDate",
        "warehouseId", "storageLocationId",
        state, "contextType", "contextId",
        quantity, revision, "updatedAt"
    )
    VALUES (
        new_id, 'iv204-a', 'iv204-product',
        p_batch, p_day, p_wh, p_loc,
        p_state::"InventoryPositionState",
        CASE WHEN p_state = 'CUSTODY' THEN 'TEST_HANDOFF' END,
        CASE WHEN p_state = 'CUSTODY' THEN 'iv204-context' END,
        0, 0, now()
    );

    RETURN new_id;
END;
$$;

-- Test helper: require a specific PostgreSQL rejection.
-- Exception blocks provide subtransaction rollback.

CREATE FUNCTION pg_temp.expect_rejection(
    test_name text,
    statement text,
    expected_state text,
    expected_constraint text
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    actual_state text;
    actual_constraint text;
BEGIN
    BEGIN
        EXECUTE statement;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            actual_state = RETURNED_SQLSTATE,
            actual_constraint = CONSTRAINT_NAME;

        IF actual_state IS DISTINCT FROM expected_state
           OR actual_constraint IS DISTINCT FROM expected_constraint THEN
            RAISE EXCEPTION
                'FAIL: %; expected % / %, got % / %',
                test_name,
                expected_state, expected_constraint,
                actual_state, actual_constraint;
        END IF;

        RAISE NOTICE 'PASS: %', test_name;
        RETURN;
    END;

    RAISE EXCEPTION
        'FAIL: % unexpectedly succeeded', test_name;
END;
$$;

-- Phase A: deployed contract, barrier active.

DO $$
BEGIN
    PERFORM pg_temp.add_position();
    PERFORM pg_temp.add_position(p_batch => 'iv204-batch');
    PERFORM pg_temp.add_position(p_day => DATE '2028-08-15');
    PERFORM pg_temp.add_position(p_state => 'CUSTODY');

    RAISE NOTICE 'PASS: legacy position identities';

    PERFORM pg_temp.expect_rejection(
        'Legacy unbatched duplicate',
        'SELECT pg_temp.add_position()',
        '23505',
        'position_available_unbatched_expiry_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Legacy batched duplicate',
        $q$SELECT pg_temp.add_position(
            p_batch => 'iv204-batch')$q$,
        '23505',
        'position_available_batch_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Activation barrier: warehouse only',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1')$q$,
        '23514',
        'InventoryPosition_location_activation_check'
    );

    PERFORM pg_temp.expect_rejection(
        'Activation barrier: warehouse and location',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1', p_loc => 'iv204-l1')$q$,
        '23514',
        'InventoryPosition_location_activation_check'
    );
END;
$$;

-- Phase B: inspect permanent constraints.
-- This DDL must never be committed.

ALTER TABLE "InventoryPosition"
    DROP CONSTRAINT "InventoryPosition_location_activation_check";

DO $$
BEGIN
    PERFORM pg_temp.add_position(p_wh => 'iv204-w1');
    PERFORM pg_temp.add_position(p_wh => 'iv204-w2');

    PERFORM pg_temp.add_position(
        p_wh => 'iv204-w1', p_loc => 'iv204-l1');

    PERFORM pg_temp.add_position(
        p_wh => 'iv204-w1', p_loc => 'iv204-l2');

    PERFORM pg_temp.add_position(
        p_batch => 'iv204-batch', p_wh => 'iv204-w1');

    PERFORM pg_temp.add_position(
        p_batch => 'iv204-batch', p_wh => 'iv204-w2');

    PERFORM pg_temp.add_position(
        p_batch => 'iv204-batch',
        p_wh => 'iv204-w1', p_loc => 'iv204-l1');

    PERFORM pg_temp.add_position(
        p_day => DATE '2028-08-15', p_wh => 'iv204-w1');

    PERFORM pg_temp.add_position(
        p_day => DATE '2028-11-20', p_wh => 'iv204-w1');

    RAISE NOTICE 'PASS: independent physical identities';

    PERFORM pg_temp.expect_rejection(
        'Duplicate warehouse-only position',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1')$q$,
        '23505',
        'position_available_unbatched_expiry_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Duplicate storage location position',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1', p_loc => 'iv204-l1')$q$,
        '23505',
        'position_available_unbatched_expiry_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Duplicate batched warehouse-only position',
        $q$SELECT pg_temp.add_position(
            p_batch => 'iv204-batch',
            p_wh => 'iv204-w1')$q$,
        '23505',
        'position_available_batch_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Duplicate localized batch',
        $q$SELECT pg_temp.add_position(
            p_batch => 'iv204-batch',
            p_wh => 'iv204-w1', p_loc => 'iv204-l1')$q$,
        '23505',
        'position_available_batch_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Duplicate localized expiration date',
        $q$SELECT pg_temp.add_position(
            p_day => DATE '2028-08-15',
            p_wh => 'iv204-w1')$q$,
        '23505',
        'position_available_unbatched_expiry_uq'
    );

    PERFORM pg_temp.expect_rejection(
        'Cross-tenant warehouse',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-wf')$q$,
        '23503',
        'InventoryPosition_warehouseId_companyId_fkey'
    );

    PERFORM pg_temp.expect_rejection(
        'Cross-tenant storage location',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1', p_loc => 'iv204-lf')$q$,
        '23503',
        'InventoryPosition_storageLocationId_companyId_warehouseId_fkey'
    );

    PERFORM pg_temp.expect_rejection(
        'Location belongs to another warehouse',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w2', p_loc => 'iv204-l1')$q$,
        '23503',
        'InventoryPosition_storageLocationId_companyId_warehouseId_fkey'
    );

    PERFORM pg_temp.expect_rejection(
        'Location without warehouse',
        $q$SELECT pg_temp.add_position(
            p_loc => 'iv204-l1')$q$,
        '23514',
        'InventoryPosition_location_requires_warehouse_check'
    );

    PERFORM pg_temp.expect_rejection(
        'Localized CUSTODY is forbidden',
        $q$SELECT pg_temp.add_position(
            p_wh => 'iv204-w1', p_state => 'CUSTODY')$q$,
        '23514',
        'InventoryPosition_custody_location_check'
    );

    PERFORM pg_temp.expect_rejection(
        'Duplicate legacy custody',
        $q$SELECT pg_temp.add_position(
            p_state => 'CUSTODY')$q$,
        '23505',
        'position_custody_unbatched_expiry_uq'
    );

    PERFORM pg_temp.add_position(
        p_batch => 'iv204-batch', p_state => 'CUSTODY');

    PERFORM pg_temp.expect_rejection(
        'Duplicate batched custody',
        $q$SELECT pg_temp.add_position(
            p_batch => 'iv204-batch', p_state => 'CUSTODY')$q$,
        '23505',
        'position_custody_batch_uq'
    );
END;
$$;

-- Phase C: direct location identity mutation.

DO $$
DECLARE
    position_id text;
BEGIN
    position_id := pg_temp.add_position(
        p_day => DATE '2031-01-01',
        p_wh => 'iv204-w1'
    );

    PERFORM pg_temp.expect_rejection(
        'Direct warehouse change',
        format(
            'UPDATE "InventoryPosition"
             SET "warehouseId" = %L WHERE id = %L',
            'iv204-w2', position_id
        ),
        '23514',
        'InventoryPosition_location_identity_guard'
    );

    PERFORM pg_temp.expect_rejection(
        'Direct storage location change',
        format(
            'UPDATE "InventoryPosition"
             SET "storageLocationId" = %L WHERE id = %L',
            'iv204-l1', position_id
        ),
        '23514',
        'InventoryPosition_location_identity_guard'
    );

    PERFORM pg_temp.expect_rejection(
        'Direct warehouse removal',
        format(
            'UPDATE "InventoryPosition"
             SET "warehouseId" = NULL WHERE id = %L',
            position_id
        ),
        '23514',
        'InventoryPosition_location_identity_guard'
    );

    UPDATE "InventoryPosition"
    SET quantity = 7,
        revision = revision + 1,
        "warehouseId" = "warehouseId",
        "storageLocationId" = "storageLocationId"
    WHERE id = position_id;

    IF NOT EXISTS (
        SELECT 1 FROM "InventoryPosition"
        WHERE id = position_id
          AND quantity = 7
          AND revision = 1
          AND "warehouseId" = 'iv204-w1'
          AND "storageLocationId" IS NULL
    ) THEN
        RAISE EXCEPTION 'FAIL: legitimate balance update';
    END IF;

    RAISE NOTICE 'PASS: legitimate quantity and revision update';
END;
$$;

-- Never commit the localized fixtures or barrier removal.
ROLLBACK;

-- Phase D: verify restoration outside the test transaction.

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public."InventoryPosition"'::regclass
          AND conname = 'InventoryPosition_location_activation_check'
          AND convalidated
    ) THEN
        RAISE EXCEPTION 'FAIL: activation barrier not restored';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "InventoryPosition"
        WHERE "warehouseId" IS NOT NULL
           OR "storageLocationId" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'FAIL: localized position residue';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "Company"
        WHERE id IN ('iv204-a', 'iv204-b')
    ) THEN
        RAISE EXCEPTION 'FAIL: synthetic fixture residue';
    END IF;

    RAISE NOTICE 'PASS: activation barrier restored';
    RAISE NOTICE 'PASS: zero localized position residue';
    RAISE NOTICE 'PASS: synthetic fixtures rolled back';
    RAISE NOTICE 'INV-V2-04 FOUNDATION SUITE: PASS';
END;
$$;