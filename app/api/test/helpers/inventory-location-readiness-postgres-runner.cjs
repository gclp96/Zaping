/* INV-V2-06: disposable PostgreSQL integration runner. */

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
const baseline = '46df362d997b43756b34d45cddbb1f9fd752953b';
const schema = 'app/api/prisma/schema.prisma';
const migrationRoot = 'app/api/prisma/migrations';

const runId = crypto.randomBytes(12).toString('hex');
const adminPassword = crypto.randomBytes(24).toString('hex');
const runtimePassword = crypto.randomBytes(24).toString('hex');

const container = `zaping-inv-v2-06-${runId}`;
const database = 'zaping_inv_v2_06_test';
const runtimeRole = 'zaping_inv_v2_06';

const prisma = path.join(api, 'node_modules/prisma/build/index.js');

const jest = path.join(api, 'node_modules/jest/bin/jest.js');

const suite = path.join(
  api,
  'test/inventory-location-readiness.postgres.e2e-spec.ts',
);

let containerId;
let stageDirectory;
let stage = 'preflight';

const env = {
  ...process.env,
  NODE_ENV: 'test',
};

delete env.DATABASE_URL;
delete env.DIRECT_URL;
delete env.SHADOW_DATABASE_URL;
delete env.INV_V2_06_DATABASE_URL;
delete env.INV_V2_06_CONTAINER_ID;
delete env.INV_V2_06_RUN_ID;
delete env.RUN_INV_V2_06_POSTGRES;
delete env.DOCKER_HOST;
delete env.DOCKER_CONTEXT;

function redact(value) {
  return String(value)
    .split(adminPassword)
    .join('[REDACTED]')
    .split(runtimePassword)
    .join('[REDACTED]')
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/g, '[DATABASE_URL]');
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

function docker(args, options = {}) {
  return run('docker', args, options).trim();
}

function stageBaseline() {
  const git = (...args) => run('git', args, { cwd: root });
  git('merge-base', '--is-ancestor', baseline, 'HEAD');
  git('diff', '--quiet', baseline, '--', schema, migrationRoot);
  assert.equal(git('ls-files', '--others', '--', schema, migrationRoot), '');
  const files = git(
    'ls-tree',
    '-r',
    '--name-only',
    baseline,
    '--',
    schema,
    migrationRoot,
  )
    .trim()
    .split(/\r?\n/);
  assert.ok(files.includes(schema));
  const migrations = [];
  for (const file of files) {
    const relative = file.slice('app/api/prisma/'.length);
    const destination = path.join(stageDirectory, relative);
    const content = git('show', `${baseline}:${file}`);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
    const match = /^migrations\/([^/]+)\/migration\.sql$/.exec(relative);
    if (match) {
      migrations.push({
        name: match[1],
        checksum: crypto.createHash('sha256').update(content).digest('hex'),
      });
    }
  }
  assert.ok(migrations.length > 0);
  return migrations;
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

function inspectContainer() {
  const metadata = JSON.parse(
    docker(['inspect', '--format', '{{json .}}', containerId]),
  );

  assert.equal(metadata.Id, containerId);
  assert.equal(metadata.Name, `/${container}`);
  assert.equal(metadata.Config.Labels['zaping.ticket'], 'INV-V2-06');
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
  assert.ok(fs.existsSync(suite), 'INV-V2-06 integration suite is missing');

  const endpoint = docker([
    'context',
    'inspect',
    '--format',
    '{{.Endpoints.docker.Host}}',
  ]);
  assert.match(endpoint, /^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/);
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
  stageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'zaping-inv-v2-06-'));

  env.DOTENV_CONFIG_PATH = path.join(stageDirectory, 'no-dotenv');

  const expectedMigrations = stageBaseline();
  console.log(`PASS: schema and migration sources match ${baseline}`);

  stage = 'create isolated PostgreSQL';

  containerId = docker(
    [
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--name',
      container,
      '--label',
      'zaping.ticket=INV-V2-06',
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

    GRANT SELECT, INSERT, UPDATE, DELETE
      ON ALL TABLES IN SCHEMA public
      TO ${runtimeRole};

    COMMENT ON DATABASE ${database} IS '${runId}';
  `);

  const runtimeUrl =
    `postgresql://${runtimeRole}:${runtimePassword}` +
    `@127.0.0.1:${port}/${database}` +
    '?schema=public&connection_limit=8';

  stage = 'integration tests';

  const report = path.join(stageDirectory, 'jest-result.json');

  try {
    run(
      process.execPath,
      [
        jest,
        '--config',
        'test/jest-e2e.json',
        '--runInBand',
        '--runTestsByPath',
        suite,
        '--json',
        '--outputFile',
        report,
      ],
      {
        env: {
          ...env,
          DATABASE_URL: runtimeUrl,
          RUN_INV_V2_06_POSTGRES: '1',
          INV_V2_06_DATABASE_URL: runtimeUrl,
          INV_V2_06_CONTAINER_ID: containerId,
          INV_V2_06_RUN_ID: runId,
        },
      },
    );
  } finally {
    verifyBarrier();
    console.log('PASS: activation barrier preserved; zero localized positions');
  }

  const results = JSON.parse(fs.readFileSync(report, 'utf8'));

  assert.equal(results.success, true);
  assert.equal(results.numTotalTestSuites, 1);
  assert.equal(results.numPassedTestSuites, 1);
  assert.equal(results.numFailedTestSuites, 0);
  assert.equal(results.numPendingTestSuites, 0);
  assert.equal(results.numRuntimeErrorTestSuites, 0);
  assert.equal(results.numPassedTests, 9);
  assert.equal(results.numTotalTests, 9);
  assert.equal(results.numFailedTests, 0);
  assert.equal(results.numPendingTests, 0);
  assert.equal(results.numTodoTests, 0);
  assert.deepEqual(
    results.testResults.flatMap((result) =>
      result.assertionResults.map((test) => [
        test.title.split(':')[0],
        test.status,
      ]),
    ),
    Array.from({ length: 9 }, (_, index) => [`PG-0${index + 1}`, 'passed']),
  );
  for (const test of results.testResults[0].assertionResults) {
    console.log(`PASS: ${test.title}`);
  }

  console.log(
    `PASS: PostgreSQL integration ${results.numPassedTests}/${results.numTotalTests}`,
  );
}

async function execute() {
  try {
    await main();
    stage = 'ephemeral cleanup';
  } finally {
    try {
      if (containerId && /^[a-f0-9]{64}$/.test(containerId)) {
        inspectContainer();

        docker(['stop', '-t', '5', containerId]);

        const cleanupDeadline = Date.now() + 15000;

        while (true) {
          const remaining = docker([
            'ps',
            '-a',
            '--no-trunc',
            '--filter',
            `id=${containerId}`,
            '--format',
            '{{.ID}}',
          ]);

          if (remaining === '') {
            break;
          }

          assert.equal(
            remaining,
            containerId,
            'Unexpected container identity during cleanup',
          );

          if (Date.now() >= cleanupDeadline) {
            throw new Error(
              'Owned ephemeral container was not removed within the cleanup deadline',
            );
          }

          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        console.log(
          `PASS: PG-10 owned ephemeral container removed (${container})`,
        );
      }
    } finally {
      if (stageDirectory) {
        const ownedStage = fs.realpathSync(stageDirectory);
        assert.equal(path.dirname(ownedStage), fs.realpathSync(os.tmpdir()));
        assert.match(
          path.basename(ownedStage),
          /^zaping-inv-v2-06-[a-zA-Z0-9]+$/,
        );
        fs.rmSync(ownedStage, { recursive: true });
        assert.equal(fs.existsSync(ownedStage), false);
      }
    }
  }

  console.log('INV-V2-06 POSTGRESQL INTEGRATION: PASS');
}

execute().catch((error) => {
  console.error(`INV-V2-06 failed at stage: ${stage}`);

  console.error(redact(error.stack ?? error.message));

  process.exitCode = 1;
});
