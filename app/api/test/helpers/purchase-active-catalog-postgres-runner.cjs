/* PUR-ACTIVE-01: opt-in, owns one new PostgreSQL 16 tmpfs container. */
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const cwd = path.resolve(__dirname, '../..');
const root = path.resolve(cwd, '../..');
const base = 'd7aaceaa483326d1fa3b952e0f677e366f6f2d9e';
const token = randomBytes(12).toString('hex');
const adminPassword = randomBytes(24).toString('hex');
const password = randomBytes(24).toString('hex');
const name = `zaping-pur-active-${token}`;
const database = `qa_pur_active_${token}`;
const role = 'qa_pur_active';
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused',
  DOTENV_CONFIG_PATH: path.join(
    cwd,
    'node_modules',
    `.pur-active-${token}.env`,
  ),
};
for (const k of Object.keys(env)) {
  if (
    /^PUR_ACTIVE_|^RUN_PUR_ACTIVE_PG$|^PG(?:HOST|PORT|DATABASE|USER|PASSWORD|SERVICE|OPTIONS)/i.test(
      k,
    )
  )
    delete env[k];
}
let containerId;
let stage = 'preflight';
const redact = (value) =>
  String(value ?? '')
    .replaceAll(adminPassword, '[REDACTED]')
    .replaceAll(password, '[REDACTED]')
    .replace(/postgres(?:ql)?:\/\/\S+/g, '[REDACTED URL]');
function run(file, args, options = {}) {
  return execFileSync(file, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 300000,
    ...options,
  }).trim();
}
function inspect(id) {
  return JSON.parse(run('docker', ['inspect', '--format', '{{json .}}', id]));
}
function sql(query, user = 'postgres', db = database) {
  return run(
    'docker',
    [
      'exec',
      '-i',
      containerId,
      'psql',
      '-X',
      '-q',
      '-t',
      '-A',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      user,
      '-d',
      db,
    ],
    { input: query },
  );
}
try {
  assert.deepEqual(process.argv.slice(2), ['--run-isolated']);
  // Require the reviewed migration lineage without pinning HEAD or its branch.
  run('git', ['merge-base', '--is-ancestor', base, 'HEAD'], { cwd: root });
  assert.equal(
    run(
      'git',
      [
        'status',
        '--porcelain',
        '--',
        'app/api/prisma',
        'app/api/prisma.config.ts',
      ],
      { cwd: root },
    ),
    '',
  );
  assert.ok(
    !Object.keys(process.env).some((key) =>
      /^DATABASE_URL$|^DOTENV_CONFIG_/i.test(key),
    ),
    'Existing database or dotenv configuration',
  );
  assert.ok(
    !fs.existsSync(path.join(cwd, '.env')) &&
      !fs.existsSync(path.join(root, '.env')),
    'Existing dotenv file',
  );
  assert.ok(!fs.existsSync(env.DOTENV_CONFIG_PATH));
  const migrations = fs
    .readdirSync(path.join(cwd, 'prisma/migrations'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory());
  assert.equal(migrations.length, 62);
  assert.equal(
    migrations
      .map((entry) => entry.name)
      .sort()
      .at(-1),
    '20261125174000_hc_preferred_hospital',
  );
  stage = 'create new PostgreSQL container';
  containerId = run(
    'docker',
    [
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--label',
      `zaping.pur-active=${token}`,
      '--tmpfs',
      '/var/lib/postgresql/data:rw,noexec,nosuid,size=512m',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_PASSWORD',
      '--env',
      `POSTGRES_DB=${database}`,
      'postgres:16',
    ],
    { env: { ...env, POSTGRES_PASSWORD: adminPassword } },
  );
  assert.match(containerId, /^[a-f0-9]{64}$/);
  stage = 'verify isolated container';
  const meta = inspect(containerId);
  assert.equal(meta.Id, containerId);
  assert.equal(meta.Config.Labels['zaping.pur-active'], token);
  assert.ok(
    meta.State.Running &&
      meta.HostConfig.AutoRemove &&
      meta.HostConfig.Tmpfs['/var/lib/postgresql/data'],
  );
  assert.ok(
    meta.Mounts.every(
      (m) => m.Type === 'tmpfs' && m.Destination === '/var/lib/postgresql/data',
    ),
  );
  const ports = meta.NetworkSettings.Ports['5432/tcp'];
  assert.equal(ports.length, 1);
  const port = ports[0].HostPort;
  assert.equal(ports[0].HostIp, '127.0.0.1');
  assert.match(port, /^\d+$/);
  assert.ok(!['5432', '5433', '5434', '5436'].includes(port));
  stage = 'readiness and identity';
  run('docker', [
    'exec',
    containerId,
    'sh',
    '-c',
    'i=0; until pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 40 ] || exit 1; sleep 1; done',
  ]);
  assert.equal(sql('SELECT current_database();'), database);
  assert.equal(
    sql(
      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';",
    ),
    '0',
  );
  assert.match(
    sql("SELECT current_setting('server_version_num');"),
    /^16\d{4}$/,
  );
  sql(`COMMENT ON DATABASE ${database} IS 'PUR-ACTIVE-01:${token}';`);
  const adminUrl = `postgresql://postgres:${adminPassword}@127.0.0.1:${port}/${database}`;
  const prisma = path.join(cwd, 'node_modules/prisma/build/index.js');
  stage = 'deploy and validate 62 official migrations';
  for (const action of ['deploy', 'status']) {
    console.log(
      redact(
        run(
          process.execPath,
          [prisma, 'migrate', action, '--schema', 'prisma/schema.prisma'],
          { env: { ...env, DATABASE_URL: adminUrl } },
        ),
      ),
    );
  }
  assert.equal(
    sql(
      'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;',
    ),
    '62',
  );
  assert.equal(
    sql(
      'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;',
    ),
    '0',
  );
  stage = 'create restricted runtime role';
  sql(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    GRANT CONNECT ON DATABASE ${database} TO ${role};
    GRANT USAGE ON SCHEMA public TO ${role};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role};`);
  const url = `postgresql://${role}:${password}@127.0.0.1:${port}/${database}`;
  console.log(
    `Verified isolated PUR-ACTIVE target: 127.0.0.1:${port}/${database}; tmpfs; 62 migrations applied.`,
  );
  stage = 'run focal PostgreSQL purchase tests';
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/jest/bin/jest.js',
      '--config',
      'test/jest-e2e.json',
      '--runInBand',
      '--runTestsByPath',
      'test/purchase-active-catalog.postgres.e2e-spec.ts',
    ],
    {
      cwd,
      encoding: 'utf8',
      timeout: 300000,
      env: {
        ...env,
        DATABASE_URL: url,
        RUN_PUR_ACTIVE_PG: '1',
        PUR_ACTIVE_PG_URL: url,
        PUR_ACTIVE_CONTAINER: name,
        PUR_ACTIVE_CONTAINER_ID: containerId,
        PUR_ACTIVE_TOKEN: token,
      },
    },
  );
  console.log(redact(result.stdout));
  console.log(redact(result.stderr));
  assert.equal(result.status, 0);
  assert.match(result.stderr + result.stdout, /Tests:\s+16 passed, 16 total/);
  console.log('PUR-ACTIVE PostgreSQL acceptance: PASS');
} catch (error) {
  console.error(`PUR-ACTIVE failed at ${stage}`);
  console.error(redact(error.stdout));
  console.error(
    redact(
      error.stderr ||
        (stage === 'preflight'
          ? error.message
          : 'See failing stage; credentials omitted.'),
    ),
  );
  process.exitCode = 1;
} finally {
  if (containerId && /^[a-f0-9]{64}$/.test(containerId)) {
    try {
      const meta = inspect(containerId);
      assert.equal(meta.Id, containerId);
      assert.equal(meta.Config.Labels['zaping.pur-active'], token);
      run('docker', ['rm', '--force', containerId]);
      console.log('Task-owned PUR-ACTIVE container/tmpfs cleanup: PASS');
    } catch {
      console.error(
        `Cleanup failed for task-owned container ${name}; do not remove other resources.`,
      );
      process.exitCode = 1;
    }
  }
}
