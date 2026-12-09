/* INV-V2-04: isolated foundation and historical upgrade runner. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const api = path.resolve(__dirname, '..');
const root = path.resolve(api, '../..');

const baseline = '8eeeb7f8f19ca621db02d899c9e33dbde6647eb7';
const migration = '20261208000100_add_inventory_position_foundation';

const suffix = crypto.randomBytes(6).toString('hex');
const container = `zaping-inv-v2-04-run-${suffix}`;
const password = crypto.randomBytes(24).toString('hex');

const database = 'zaping_inv_v2_04_test';
const freshDatabase = 'zaping_inv_v2_04_fresh_test';
const role = 'zaping_inv_v2_04';

const prisma = path.join(api, 'node_modules/prisma/build/index.js');
const jest = path.join(api, 'node_modules/jest/bin/jest.js');

let containerId;
let stage;

const env = {
  ...process.env,
  NODE_ENV: 'test',
};

delete env.DATABASE_URL;
delete env.INV_V2_04_REPLAY_DATABASE_URL;
delete env.INV_V2_04_CONTAINER_ID;
delete env.RUN_INV_V2_04_REPLAY_PG;

function redact(value) {
  return String(value).split(password).join('[REDACTED]');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: api,
    env,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });

  if (result.error || result.status !== 0) {
    throw new Error(
      redact(
        [
          command,
          `exit=${result.status}`,
          result.error?.message ?? '',
          result.stdout ?? '',
          result.stderr ?? '',
        ].join('\n'),
      ),
    );
  }

  return result.stdout ?? '';
}

function sql(db, statement) {
  assert.ok([database, freshDatabase].includes(db));
  assert.ok(containerId);

  return run(
    'docker',
    [
      'exec',
      '-i',
      containerId,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      role,
      '-d',
      db,
    ],
    { input: statement },
  ).trim();
}

function sqlFile(db, filename) {
  return sql(db, fs.readFileSync(path.join(__dirname, filename), 'utf8'));
}

function databaseUrl(port, db) {
  assert.ok([database, freshDatabase].includes(db));

  return `postgresql://${role}:${password}@127.0.0.1:${port}/${db}?schema=public`;
}

function verifyIdentity(db, expectedTables) {
  const identity = JSON.parse(
    sql(
      db,
      `SELECT json_build_object(
        'database', current_database(),
        'role', current_user,
        'version', current_setting('server_version_num')::int,
        'tables', (
          SELECT count(*)
          FROM information_schema.tables
          WHERE table_schema = 'public'
        )
      );`,
    ),
  );

  assert.equal(identity.database, db);
  assert.equal(identity.role, role);
  assert.ok(identity.version >= 160000 && identity.version < 170000);

  if (expectedTables !== undefined) {
    assert.equal(identity.tables, expectedTables);
  }
}

function verifyMigrations(db, expected) {
  const result = JSON.parse(
    sql(
      db,
      `SELECT json_build_object(
        'applied', count(*) FILTER (
          WHERE finished_at IS NOT NULL
            AND rolled_back_at IS NULL
        ),
        'failed', count(*) FILTER (
          WHERE finished_at IS NULL
            AND rolled_back_at IS NULL
        )
      ) FROM "_prisma_migrations";`,
    ),
  );

  assert.equal(result.applied, expected);
  assert.equal(result.failed, 0);
}

function deploy(port, db) {
  run(
    process.execPath,
    [prisma, 'migrate', 'deploy', '--schema', 'schema.prisma'],
    {
      cwd: stage,
      env: { ...env, DATABASE_URL: databaseUrl(port, db) },
    },
  );
}

function snapshot(db) {
  return sql(
    db,
    `SELECT 'Product', count(*),
        md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text)
      FROM "Product" t
      UNION ALL
      SELECT 'InventoryBatch', count(*),
        md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text)
      FROM "InventoryBatch" t
      UNION ALL
      SELECT 'InventoryPosition', count(*),
        md5(jsonb_agg(
          (to_jsonb(t) - 'warehouseId' - 'storageLocationId')
          ORDER BY id
        )::text)
      FROM "InventoryPosition" t
      UNION ALL
      SELECT 'InventoryPhysicalEffect', count(*),
        md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text)
      FROM "InventoryPhysicalEffect" t
      UNION ALL
      SELECT 'InventoryPhysicalEffectLine', count(*),
        md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text)
      FROM "InventoryPhysicalEffectLine" t
      ORDER BY 1;`,
  );
}

function verifyBarrier(db, expectedPositions) {
  const state = JSON.parse(
    sql(
      db,
      `SELECT json_build_object(
        'positions', (SELECT count(*) FROM "InventoryPosition"),
        'localized', (
          SELECT count(*) FROM "InventoryPosition"
          WHERE "warehouseId" IS NOT NULL
             OR "storageLocationId" IS NOT NULL
        ),
        'barrier', EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'public."InventoryPosition"'::regclass
            AND conname = 'InventoryPosition_location_activation_check'
            AND convalidated
        )
      );`,
    ),
  );

  assert.deepEqual(state, {
    positions: expectedPositions,
    localized: 0,
    barrier: true,
  });
}

function schemaDump(db) {
  return run('docker', [
    'exec',
    containerId,
    'pg_dump',
    '--schema-only',
    '--no-owner',
    '--no-privileges',
    '-U',
    role,
    '-d',
    db,
  ])
    .split(/\r?\n/)
    .filter((line) => !/^\\(?:un)?restrict\s/.test(line))
    .join('\n');
}

async function main() {
  run('git', ['merge-base', '--is-ancestor', baseline, 'HEAD'], {
    cwd: root,
  });

  stage = fs.mkdtempSync(path.join(os.tmpdir(), 'zaping-inv-v2-04-'));

  env.DOTENV_CONFIG_PATH = path.join(stage, 'no-dotenv');

  const files = run(
    'git',
    [
      'ls-tree',
      '-r',
      '--name-only',
      baseline,
      '--',
      'app/api/prisma/migrations',
    ],
    { cwd: root },
  )
    .trim()
    .split(/\r?\n/)
    .filter((file) => file.endsWith('/migration.sql'))
    .sort();

  assert.equal(files.length, 64);

  const migrationRoot = path.join(api, 'prisma/migrations');
  const stageMigrations = path.join(stage, 'migrations');

  fs.mkdirSync(stageMigrations);

  for (const file of files) {
    const original = run('git', ['show', `${baseline}:${file}`], {
      cwd: root,
    });

    const currentPath = path.join(root, file);
    const current = fs.readFileSync(currentPath, 'utf8');

    assert.equal(
      current.replace(/\r\n/g, '\n'),
      original.replace(/\r\n/g, '\n'),
      `Historical migration changed: ${file}`,
    );

    const relative = file.replace('app/api/prisma/migrations/', '');
    const destination = path.join(stageMigrations, relative);

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(currentPath, destination);
  }

  fs.copyFileSync(
    path.join(migrationRoot, 'migration_lock.toml'),
    path.join(stageMigrations, 'migration_lock.toml'),
  );

  fs.writeFileSync(
    path.join(stage, 'schema.prisma'),
    run('git', ['show', `${baseline}:app/api/prisma/schema.prisma`], {
      cwd: root,
    }),
  );

  console.log('PASS: 64 historical migrations verified');

  containerId = run(
    'docker',
    [
      'run',
      '--detach',
      '--rm',
      '--name',
      container,
      '--label',
      'zaping.ticket=INV-V2-04',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,noexec,nosuid,size=1073741824',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      `POSTGRES_USER=${role}`,
      '--env',
      `POSTGRES_DB=${database}`,
      '--env',
      'POSTGRES_PASSWORD',
      'postgres:16',
    ],
    { env: { ...env, POSTGRES_PASSWORD: password } },
  ).trim();

  assert.match(containerId, /^[a-f0-9]{64}$/);

  const deadline = Date.now() + 60000;

  while (true) {
    try {
      run('docker', [
        'exec',
        containerId,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        role,
        '-d',
        database,
      ]);
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  const metadata = JSON.parse(
    run('docker', ['inspect', '--format', '{{json .}}', containerId]),
  );

  assert.equal(metadata.Id, containerId);
  assert.equal(metadata.Name, '/' + container);
  assert.equal(metadata.State.Running, true);
  assert.equal(metadata.HostConfig.AutoRemove, true);
  assert.equal(metadata.Config.Labels['zaping.ticket'], 'INV-V2-04');
  assert.ok(metadata.HostConfig.Tmpfs['/var/lib/postgresql/data']);
  assert.ok(metadata.Mounts.every((mount) => mount.Type === 'tmpfs'));

  const ports = metadata.NetworkSettings.Ports['5432/tcp'];

  assert.equal(ports.length, 1);
  assert.equal(ports[0].HostIp, '127.0.0.1');

  const port = ports[0].HostPort;
  assert.match(port, /^\d+$/);

  verifyIdentity(database, 0);
  console.log(`PASS: isolated PostgreSQL 16 on port ${port}`);

  // Phase 1: historical baseline.
  deploy(port, database);
  verifyMigrations(database, 64);

  sqlFile(database, 'inventory-position-foundation-fixture.sql');

  const before = snapshot(database);

  assert.equal(before.split('\n').length, 5);

  for (const expected of [
    'Product|1|',
    'InventoryBatch|1|',
    'InventoryPosition|4|',
    'InventoryPhysicalEffect|2|',
    'InventoryPhysicalEffectLine|3|',
  ]) {
    assert.ok(before.split('\n').some((line) => line.startsWith(expected)));
  }

  console.log('PASS: historical fixture and baseline snapshot');

  // Phase 2: install candidate migration.
  fs.cpSync(
    path.join(migrationRoot, migration),
    path.join(stageMigrations, migration),
    { recursive: true },
  );

  fs.copyFileSync(
    path.join(api, 'prisma/schema.prisma'),
    path.join(stage, 'schema.prisma'),
  );

  deploy(port, database);
  verifyMigrations(database, 65);

  assert.equal(snapshot(database), before);
  verifyBarrier(database, 4);

  console.log('PASS: upgrade 64 -> 65 and historical preservation');

  // Phase 3: permanent SQL constraints and rollback.
  sqlFile(database, 'inventory-position-foundation.postgres.sql');

  verifyBarrier(database, 4);
  assert.equal(snapshot(database), before);

  console.log('PASS: PostgreSQL constraints and rollback');

  // Phase 4: generate and test the candidate client.
  run(
    process.execPath,
    [prisma, 'generate', '--schema', 'prisma/schema.prisma'],
    {
      env: { ...env, DATABASE_URL: databaseUrl(port, database) },
    },
  );

  const report = path.join(stage, 'replay.json');

  run(
    process.execPath,
    [
      jest,
      '--config',
      'test/jest-e2e.json',
      '--runInBand',
      '--runTestsByPath',
      'test/inventory-position-foundation-replay.postgres.e2e-spec.ts',
      '--json',
      '--outputFile',
      report,
    ],
    {
      env: {
        ...env,
        DATABASE_URL: databaseUrl(port, database),
        RUN_INV_V2_04_REPLAY_PG: '1',
        INV_V2_04_REPLAY_DATABASE_URL: databaseUrl(port, database),
        INV_V2_04_CONTAINER_ID: containerId,
      },
    },
  );

  const results = JSON.parse(fs.readFileSync(report, 'utf8'));

  assert.equal(results.numPassedTestSuites, 1);
  assert.equal(results.numPassedTests, 6);
  assert.equal(results.numFailedTests, 0);
  assert.equal(results.numPendingTests, 0);

  assert.equal(snapshot(database), before);

  console.log('PASS: historical replay 6/6');

  // Phase 5: independent fresh installation.
  run('docker', [
    'exec',
    containerId,
    'createdb',
    '-U',
    role,
    `--maintenance-db=${database}`,
    '-O',
    role,
    freshDatabase,
  ]);

  verifyIdentity(freshDatabase, 0);

  deploy(port, freshDatabase);
  verifyMigrations(freshDatabase, 65);
  verifyBarrier(freshDatabase, 0);

  assert.equal(schemaDump(database), schemaDump(freshDatabase));

  console.log('PASS: fresh installation 0 -> 65');
  console.log('PASS: fresh / upgrade schema equivalence');
}

async function execute() {
  try {
    await main();
  } finally {
    try {
      if (containerId) {
        const actual = run('docker', [
          'inspect',
          '--format',
          '{{.Id}}',
          containerId,
        ]).trim();

        assert.equal(actual, containerId);

        run('docker', ['stop', '-t', '5', containerId]);

        console.log('PASS: owned ephemeral container destroyed');
      }
    } finally {
      if (stage) {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    }
  }

  console.log('INV-V2-04 AUTOMATED FOUNDATION: PASS');
}

execute().catch((error) => {
  console.error(redact(error.stack ?? error.message));
  process.exitCode = 1;
});
