/* INV-V2-09: disposable PostgreSQL integration runner. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

if (process.argv.length !== 3 || process.argv[2] !== '--run-isolated') {
  console.error('Requires --run-isolated. No existing database will be used.');
  process.exit(1);
}

const api = path.resolve(__dirname, '../..');
const root = path.resolve(api, '../..');
const baseline = 'a9b2f73a70632b594f5b8e0f675de3f6ee85764b';
const schema = 'app/api/prisma/schema.prisma';
const migrationRoot = 'app/api/prisma/migrations';

const runId = crypto.randomBytes(12).toString('hex');
const adminPassword = crypto.randomBytes(24).toString('hex');
const runtimePassword = crypto.randomBytes(24).toString('hex');

const container = `zaping-inv-v2-09-${runId}`;
const database = 'zaping_inv_v2_09_test';
const runtimeRole = 'zaping_inv_v2_09';

const prisma = path.join(api, 'node_modules/prisma/build/index.js');

const jest = path.join(api, 'node_modules/jest/bin/jest.js');

const suite = path.join(
  api,
  'test/localized-outbound.postgres.e2e-spec.ts',
);

let containerId;
let launchAttempted = false;
let stageDirectory;
let stage = 'preflight';

// Keep the local Docker socket context and executable resolution, without app environment variables.
const env = Object.fromEntries(
  ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DOCKER_CONFIG'].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]],
  ),
);
env.NODE_ENV = 'test';

function redact(value) {
  return String(value)
    .split(adminPassword)
    .join('[REDACTED]')
    .split(runtimePassword)
    .join('[REDACTED]')
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/g, '[DATABASE_URL]');
}

function run(command, args, { includeStderr = false, ...options } = {}) {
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

  return (result.stdout ?? '') + (includeStderr ? (result.stderr ?? '') : '');
}

function docker(args, options = {}) {
  return run('docker', args, options).trim();
}

function stageBaseline() {
  const git = (...args) => run('git', args, { cwd: root });

  git('merge-base', '--is-ancestor', baseline, 'HEAD');

  const outboundBaseline =
    '19f6f0fa2b3769313c7ce33668003e63cb51a6c3';

  git(
    'merge-base',
    '--is-ancestor',
    outboundBaseline,
    'HEAD',
  );

  assert.equal(
    fs.readFileSync(path.join(root, schema), 'utf8'),
    git('show', `${outboundBaseline}:${schema}`),
    'Unexpected schema changes in INV-V2-09',
  );

  const newMigration = '20261214000100_add_purchase_receipt_location';

  const files = git(
    'ls-tree',
    '-r',
    '--name-only',
    baseline,
    '--',
    migrationRoot,
  )
    .trim()
    .split(/\r?\n/);

  const migrations = [];

  for (const file of files) {
    const relative = file.slice('app/api/prisma/'.length);
    const destination = path.join(stageDirectory, relative);
    const content = git('show', `${baseline}:${file}`);

    assert.equal(
      fs.readFileSync(path.join(root, file), 'utf8'),
      content,
      `Historical migration source changed: ${file}`,
    );

    fs.mkdirSync(path.dirname(destination), {
      recursive: true,
    });

    fs.writeFileSync(destination, content);

    const match = /^migrations\/([^/]+)\/migration\.sql$/.exec(relative);

    if (match) {
      migrations.push({
        name: match[1],
        checksum: crypto.createHash('sha256').update(content).digest('hex'),
      });
    }
  }

  assert.equal(migrations.length, 65);

  const expectedDirectories = [
    ...migrations.map((migration) => migration.name),
    newMigration,
  ].sort();

  const actualDirectories = fs
    .readdirSync(path.join(root, migrationRoot), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assert.deepEqual(actualDirectories, expectedDirectories);

  const relative = `migrations/${newMigration}/migration.sql`;

  const content = fs.readFileSync(
    path.join(root, 'app/api/prisma', relative),
    'utf8',
  );

  const destination = path.join(stageDirectory, relative);

  fs.mkdirSync(path.dirname(destination), {
    recursive: true,
  });

  fs.writeFileSync(destination, content);

  migrations.push({
    name: newMigration,
    checksum: crypto.createHash('sha256').update(content).digest('hex'),
  });

  fs.copyFileSync(
    path.join(root, schema),
    path.join(stageDirectory, 'schema.prisma'),
  );

  assert.equal(migrations.length, 66);

  return migrations.sort((a, b) => a.name.localeCompare(b.name));
}

function sql(statement) {
  assert.ok(containerId);

  return docker(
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
      'postgres',
      '-d',
      database,
    ],
    { input: statement },
  );
}

function inspectContainer(id = containerId) {
  const metadata = JSON.parse(
    docker(['container', 'inspect', '--format', '{{json .}}', id], {
      timeout: 3000,
    }),
  );

  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(metadata.Id, id);
  assert.equal(metadata.Name, `/${container}`);
  assert.equal(metadata.Config.Labels['zaping.ticket'], 'INV-V2-09');
  assert.equal(metadata.Config.Labels['zaping.test.run'], runId);

  return metadata;
}

async function waitForPostgres() {
  const deadline = Date.now() + 60000;

  while (true) {
    try {
      docker([
        'exec',
        containerId,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        database,
      ]);

      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;

      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

function verifyBarrier() {
  const result = JSON.parse(
    sql(`
      SELECT json_build_object(
        'validated', EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conrelid =
            'public."InventoryPosition"'::regclass
          AND conname =
            'InventoryPosition_location_activation_check'
          AND convalidated
        ),
        'localized', (
          SELECT count(*)
          FROM "InventoryPosition"
          WHERE "warehouseId" IS NOT NULL
             OR "storageLocationId" IS NOT NULL
        )
      );
    `),
  );

  assert.equal(result.validated, true);
  assert.equal(result.localized, 0);
}

async function main() {
  assert.ok(fs.existsSync(prisma));
  assert.ok(fs.existsSync(jest));
  assert.ok(fs.existsSync(suite), 'INV-V2-09 integration suite is missing');

  const endpoint = docker([
    'context',
    'inspect',
    '--format',
    '{{.Endpoints.docker.Host}}',
  ]);
  assert.match(endpoint, /^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/);
  const security = JSON.parse(
    docker(['info', '--format', '{{json .SecurityOptions}}']),
  );
  assert.ok(security.includes('name=rootless'), 'Rootless Docker required');
  const image = docker([
    'image',
    'inspect',
    'postgres:16',
    '--format',
    '{{.Id}}',
  ]);
  assert.match(image, /^sha256:[a-f0-9]{64}$/);

  // Stage only the schema and migrations.
  // Do not copy any .env file.
  stageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'zaping-inv-v2-09-'));

  env.DOTENV_CONFIG_PATH = path.join(stageDirectory, 'no-dotenv');

  const expectedMigrations = stageBaseline();
  console.log(
    `PASS: 65 historical migrations plus 1 additive receipt migration`,
  );

  stage = 'create isolated PostgreSQL';

  launchAttempted = true;
  containerId = docker(
    [
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--name',
      container,
      '--label',
      'zaping.ticket=INV-V2-09',
      '--label',
      `zaping.test.run=${runId}`,
      '--tmpfs',
      '/var/lib/postgresql/data:rw,noexec,nosuid,size=1073741824',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      `POSTGRES_DB=${database}`,
      '--env',
      'POSTGRES_PASSWORD',
      'postgres:16',
    ],
    {
      env: {
        ...env,
        POSTGRES_PASSWORD: adminPassword,
      },
    },
  );

  assert.match(containerId, /^[a-f0-9]{64}$/);
  console.log(
    `Owned rootless container ${containerId} (${container}); image ${image}`,
  );

  stage = 'verify container isolation';

  const metadata = inspectContainer();

  assert.equal(metadata.State.Running, true);
  assert.equal(metadata.HostConfig.AutoRemove, true);
  assert.equal(metadata.Image, image);
  assert.equal(metadata.Config.Image, 'postgres:16');
  assert.ok(metadata.Config.Env.includes(`POSTGRES_DB=${database}`));

  assert.ok(metadata.HostConfig.Tmpfs['/var/lib/postgresql/data']);

  assert.ok(
    metadata.Mounts.every(
      (mount) =>
        mount.Type === 'tmpfs' &&
        mount.Destination === '/var/lib/postgresql/data',
    ),
  );

  const ports = metadata.NetworkSettings.Ports['5432/tcp'];

  assert.equal(ports.length, 1);
  assert.equal(ports[0].HostIp, '127.0.0.1');

  const port = ports[0].HostPort;

  assert.match(port, /^[1-9]\d{0,4}$/);
  assert.ok(Number(port) <= 65535 && !['5432', '5433', '5434'].includes(port));

  await waitForPostgres();

  const identity = JSON.parse(
    sql(`
      SELECT json_build_object(
        'database', current_database(),
        'role', current_user,
        'version',
          current_setting('server_version_num')::int,
        'tables', (
          SELECT count(*)
          FROM information_schema.tables
          WHERE table_schema = 'public'
        )
      );
    `),
  );

  assert.equal(identity.database, database);
  assert.equal(identity.role, 'postgres');
  assert.equal(identity.tables, 0);
  assert.ok(identity.version >= 160000 && identity.version < 170000);

  console.log(`PASS: isolated PostgreSQL 16 at 127.0.0.1:${port}/${database}`);

  stage = 'deploy existing migrations';

  const adminUrl =
    `postgresql://postgres:${adminPassword}` +
    `@127.0.0.1:${port}/${database}?schema=public`;

  run(
    process.execPath,
    [prisma, 'migrate', 'deploy', '--schema', 'schema.prisma'],
    {
      cwd: stageDirectory,
      env: {
        ...env,
        DATABASE_URL: adminUrl,
      },
    },
  );

  const migrations = JSON.parse(
    sql(`
      SELECT json_build_object(
        'applied', json_agg(
          json_build_object('name', migration_name, 'checksum', checksum)
          ORDER BY migration_name
        ) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
        'failed', count(*) FILTER (
          WHERE finished_at IS NULL
            AND rolled_back_at IS NULL
        )
      ) FROM "_prisma_migrations";
    `),
  );

  assert.deepEqual(migrations.applied, expectedMigrations);
  assert.equal(migrations.failed, 0);

  console.log(
    `PASS: ${migrations.applied.length} existing migrations (names and checksums)`,
  );

  stage = 'verify activation barrier';

  verifyBarrier();

  console.log('PASS: SQL activation barrier');

  stage = 'create temporary runtime role';

  sql(`
    CREATE ROLE ${runtimeRole}
      LOGIN PASSWORD '${runtimePassword}'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION;

    GRANT CONNECT ON DATABASE ${database}
      TO ${runtimeRole};

    GRANT USAGE ON SCHEMA public
      TO ${runtimeRole};

    GRANT SELECT ON ALL TABLES IN SCHEMA public
      TO ${runtimeRole};

    GRANT INSERT ON
      "Company", "User", "Branch", "Warehouse", "StorageLocation",
      "UserBranchAccess", "UserBranchAccessAudit",
      "Product", "Supplier", "Purchase", "PurchaseItem",
      "PurchaseReceipt", "PurchaseReceiptItem",
      "IdempotencyRecord", "InventoryBatch", "InventoryPosition",
      "InventoryPhysicalEffect", "InventoryPhysicalEffectLine",
      "InventoryMovement", "Customer",
      "Sale", "SaleItem", "Quote", "QuoteItem",
      "CompanySequence"
      TO ${runtimeRole};

    GRANT UPDATE ON
      "User", "Branch", "Product", "Purchase",
      "PurchaseReceipt", "IdempotencyRecord",
      "InventoryBatch", "InventoryPosition",
      "Sale", "Quote", "CompanySequence"
      TO ${runtimeRole};

    GRANT DELETE ON "UserBranchAccess" TO ${runtimeRole};

    COMMENT ON DATABASE ${database} IS '${runId}';
  `);

  const runtimeUrl =
    `postgresql://${runtimeRole}:${runtimePassword}` +
    `@127.0.0.1:${port}/${database}` +
    '?schema=public&connection_limit=8';

  function runPhase(phase, pattern, expectedIds) {
    const report = path.join(stageDirectory, `jest-${phase}.json`);

    run(
      process.execPath,
      [
        jest,
        '--config',
        path.join(api, 'test/jest-e2e.json'),
        '--runInBand',
        '--cacheDirectory',
        path.join(stageDirectory, 'jest-cache'),
        '--runTestsByPath',
        suite,
        '--testNamePattern',
        pattern,
        '--json',
        '--outputFile',
        report,
      ],
      {
        includeStderr: true,
        env: {
          ...env,
          DATABASE_URL: runtimeUrl,
          RUN_INV_V2_09_POSTGRES: '1',
          INV_V2_09_DATABASE_URL: runtimeUrl,
          INV_V2_09_CONTAINER_ID: containerId,
          INV_V2_09_RUN_ID: runId,
          INV_V2_09_PHASE: phase,
        },
      },
    );

    const results = JSON.parse(fs.readFileSync(report, 'utf8'));

    assert.equal(results.success, true);
    assert.equal(results.numPassedTestSuites, 1);
    assert.equal(results.numFailedTestSuites, 0);
    assert.equal(results.numFailedTests, 0);
    assert.equal(results.numTotalTests, 12);
    assert.equal(results.numPassedTests, expectedIds.length);
    assert.equal(results.numPendingTests, 12 - expectedIds.length);

    const passed = results.testResults.flatMap((result) =>
      result.assertionResults.filter((test) => test.status === 'passed'),
    );

    assert.deepEqual(
      passed.map((test) => test.title.split(':')[0]).sort(),
      [...expectedIds].sort(),
    );

    for (const test of passed) {
      console.log(`PASS: ${test.title}`);
    }

    return passed.length;
  }

  stage = 'phase A - active barrier';

  const phaseA = runPhase('A', 'PG-01:', ['PG-01']);

  verifyBarrier();

  console.log('PASS: active barrier preserved; zero localized positions');

  stage = 'isolated test-only barrier removal';

  const owned = inspectContainer();

  assert.equal(owned.State.Running, true);
  assert.equal(owned.HostConfig.AutoRemove, true);
  assert.ok(owned.HostConfig.Tmpfs['/var/lib/postgresql/data']);

  const marker = sql(`
    SELECT shobj_description(
      (SELECT oid FROM pg_database
       WHERE datname = current_database()),
      'pg_database'
    );
  `).trim();

  assert.equal(marker, runId);

  // This DDL is executed only in the newly owned tmpfs container.
  // Never modify migration files or any persistent database.
  sql(`
    ALTER TABLE public."InventoryPosition"
    DROP CONSTRAINT "InventoryPosition_location_activation_check";
  `);

  console.log('TEST ONLY: barrier removed inside owned disposable container');

  stage = 'phase B - localized outbound integration';

  const phaseB = runPhase(
    'B',
    'PG-(0[2-9]|1[0-2]):',
    Array.from(
      { length: 11 },
      (_, i) => `PG-${String(i + 2).padStart(2, '0')}`,
    ),
  );

  assert.equal(phaseA + phaseB, 12);

  console.log('PASS: PostgreSQL integration 12/12');
  console.log(
    'Disposable database will now be destroyed, including all localized fixtures.',
  );
}

function findContainerByName() {
  const found = docker(
    [
      'ps',
      '-a',
      '--no-trunc',
      '--filter',
      `name=^/${container}$`,
      '--format',
      '{{.ID}}',
    ],
    { timeout: 3000 },
  );
  if (found)
    assert.match(found, /^[a-f0-9]{64}$/, 'Expected one exact container ID');
  return found;
}

async function cleanupContainer() {
  // If Docker did not return an ID, allow a bounded interval for the daemon to
  // finish a create already in progress. Exact-name lookup alone is not proof of ownership.
  const knownId = /^[a-f0-9]{64}$/.test(containerId ?? '')
    ? containerId
    : undefined;
  const discoveryDeadline = Date.now() + 5000;
  let found = findContainerByName();
  while (!found && !knownId && Date.now() < discoveryDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    found = findContainerByName();
  }
  if (!found) {
    console.log(`PASS: CLEANUP no container found for ${container}`);
    return;
  }
  if (knownId)
    assert.equal(found, knownId, 'Container name resolved to a different ID');
  const metadata = inspectContainer(found);
  assert.equal(metadata.HostConfig.AutoRemove, true);
  if (!knownId)
    console.log(`Recovered owned container ID ${found} for cleanup`);
  if (metadata.State.Running) {
    docker(['stop', '-t', '5', found], { timeout: 10000 });
  } else {
    docker(['container', 'rm', found], { timeout: 5000 });
  }

  const cleanupDeadline = Date.now() + 15000;
  while (true) {
    const remaining = findContainerByName();
    if (!remaining) break;
    assert.equal(
      remaining,
      found,
      'Unexpected container identity during cleanup',
    );
    if (Date.now() >= cleanupDeadline) {
      throw new Error(
        `Owned container ${found} was not removed within the cleanup deadline`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`PASS: CLEANUP owned ephemeral container removed (${container})`);
}

async function execute() {
  try {
    await main();
    stage = 'ephemeral cleanup';
  } finally {
    try {
      if (launchAttempted) await cleanupContainer();
    } finally {
      if (stageDirectory) {
        const ownedStage = fs.realpathSync(stageDirectory);
        assert.equal(path.dirname(ownedStage), fs.realpathSync(os.tmpdir()));
        assert.match(
          path.basename(ownedStage),
          /^zaping-inv-v2-09-[a-zA-Z0-9]+$/,
        );
        fs.rmSync(ownedStage, { recursive: true });
        assert.equal(fs.existsSync(ownedStage), false);
        console.log('PASS: CLEANUP owned staging directory removed');
      }
    }
  }

  console.log('INV-V2-09 POSTGRESQL INTEGRATION: PASS');
}

execute().catch((error) => {
  console.error(`INV-V2-09 failed at stage: ${stage}`);

  console.error(redact(error.stack ?? error.message));

  process.exitCode = 1;
});
