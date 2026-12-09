import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import {
  PhysicalRequest,
  physicalRequestHash,
} from '../src/inventory/physical/physical-inventory.contract';
import { PhysicalInventoryRepository } from '../src/inventory/physical/physical-inventory.repository';
import { PhysicalInventoryService } from '../src/inventory/physical/physical-inventory.service';

const enabled = process.env.RUN_INV_V2_04_REPLAY_PG === '1';
const suite = enabled ? describe : describe.skip;

suite('INV-V2-04 historical physical replay', () => {
  let db: PrismaClient;

  const service = new PhysicalInventoryService(
    new PhysicalInventoryRepository(),
  );

  const companyId = '04000000-0000-4000-8000-000000000001';
  const actorId = '04000000-0000-4000-8000-000000000002';
  const productId = '04000000-0000-4000-8000-000000000003';
  const sourceId = '04000000-0000-4000-8000-000000000005';

  const available = {
    productId,
    inventoryBatchId: null,
    state: 'AVAILABLE' as const,
    contextType: null,
    contextId: null,
  };

  const credit: PhysicalRequest = {
    companyId,
    actorId,
    origin: {
      type: 'INV_V2_04_TEST',
      id: 'upgrade-credit',
      operation: 'CREDIT',
    },
    operation: {
      kind: 'CREDIT',
      credits: [{ target: available, quantity: 10 }],
    },
  };

  const transfer: PhysicalRequest = {
    companyId,
    actorId,
    origin: {
      type: 'INV_V2_04_TEST',
      id: 'upgrade-transfer',
      operation: 'TRANSFER',
    },
    operation: {
      kind: 'TRANSFER',
      transfers: [
        {
          sourceId,
          quantity: 4,
          target: {
            ...available,
            state: 'CUSTODY',
            contextType: 'TEST_HANDOFF',
            contextId: 'inv-v2-04-upgrade',
          },
        },
      ],
    },
  };

  beforeAll(async () => {
    const raw = process.env.INV_V2_04_REPLAY_DATABASE_URL;

    if (!raw || process.env.DATABASE_URL !== raw) {
      throw new Error('Dedicated replay database required');
    }

    const url = new URL(raw);
    const containerId = process.env.INV_V2_04_CONTAINER_ID;

    if (!containerId || !/^[a-f0-9]{64}$/.test(containerId)) {
      throw new Error('Owned ephemeral container required');
    }

    const metadata = JSON.parse(
      execFileSync(
        'docker',
        ['inspect', '--format', '{{json .}}', containerId],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ),
    ) as {
      Id: string;
      Name: string;
      State: {
        Running: boolean;
      };
      Config: {
        Labels: Record<string, string>;
      };
      HostConfig: {
        AutoRemove: boolean;
        Tmpfs: Record<string, string>;
      };
      Mounts: {
        Type: string;
      }[];
      NetworkSettings: {
        Ports: Record<
          string,
          { HostIp: string; HostPort: string }[] | undefined
        >;
      };
    };

    const ports = metadata.NetworkSettings.Ports['5432/tcp'];

    if (
      metadata.Id !== containerId ||
      !metadata.State.Running ||
      !metadata.HostConfig.AutoRemove ||
      !/^\/zaping-inv-v2-04-run-[a-f0-9]{12}$/.test(metadata.Name) ||
      metadata.Config.Labels['zaping.ticket'] !== 'INV-V2-04' ||
      !metadata.HostConfig.Tmpfs?.['/var/lib/postgresql/data'] ||
      metadata.Mounts.some((mount) => mount.Type !== 'tmpfs') ||
      ports?.length !== 1 ||
      ports[0].HostIp !== '127.0.0.1' ||
      ports[0].HostPort !== url.port ||
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/zaping_inv_v2_04_test' ||
      url.username !== 'zaping_inv_v2_04' ||
      !url.password ||
      url.search !== '?schema=public' ||
      url.hash
    ) {
      throw new Error('Unsafe replay database target');
    }

    db = new PrismaClient({
      datasourceUrl: raw,
    });

    const [identity] = await db.$queryRaw<
      { database: string; role: string; port: number }[]
    >`
    SELECT current_database() AS database,
           current_user AS role,
           inet_server_port() AS port
  `;

    expect(identity).toEqual({
      database: 'zaping_inv_v2_04_test',
      role: 'zaping_inv_v2_04',
      port: 5432,
    });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it('preserves the historical V1 credit hash', () => {
    expect(physicalRequestHash(credit)).toBe(
      '9ece6dce4fd11c0b84c6e654f9934e077e4d42572937579292b79fd8a571ffb5',
    );
  });

  it('preserves the historical V1 transfer hash', () => {
    expect(physicalRequestHash(transfer)).toBe(
      '631828e66b29e3e97fc81320bc960f96b5380657e44f3e5dcb9ecd78a0ba88d8',
    );
  });

  it('replays the original credit without writing', async () => {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return service.apply(tx, credit);
    });

    expect(result).toMatchObject({
      replay: true,
      projectionDeltas: [],
      effect: {
        id: '04000000-0000-4000-8000-000000000009',
        requestHash: physicalRequestHash(credit),
        lines: [
          {
            positionId: sourceId,
            delta: 10,
            quantityBefore: 0,
            quantityAfter: 10,
            revisionBefore: 0,
            revisionAfter: 1,
          },
        ],
      },
    });

    expect(result.effect.lines).toHaveLength(1);
  });

  it('replays the original transfer without writing', async () => {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return service.apply(tx, transfer);
    });

    expect(result).toMatchObject({
      replay: true,
      projectionDeltas: [],
      effect: {
        id: '04000000-0000-4000-8000-00000000000a',
        requestHash: physicalRequestHash(transfer),
        lines: [
          {
            positionId: sourceId,
            delta: -4,
            quantityBefore: 10,
            quantityAfter: 6,
            revisionBefore: 1,
            revisionAfter: 2,
          },
          {
            positionId: '04000000-0000-4000-8000-000000000006',
            delta: 4,
            quantityBefore: 0,
            quantityAfter: 4,
            revisionBefore: 0,
            revisionAfter: 1,
          },
        ],
      },
    });

    expect(result.effect.lines).toHaveLength(2);
  });

  it('rejects different intent for an existing origin', async () => {
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;

        return service.apply(tx, {
          ...credit,
          operation: {
            kind: 'CREDIT',
            credits: [{ target: available, quantity: 11 }],
          },
        });
      }),
    ).rejects.toMatchObject({
      code: 'PHYSICAL_EFFECT_MISMATCH',
    });
  });

  it('preserves the existing balances and evidence', async () => {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;

      const positions = await tx.inventoryPosition.findMany({
        where: { companyId, productId },
      });

      expect(positions).toHaveLength(4);

      expect(positions.find((p) => p.id === sourceId)).toMatchObject({
        quantity: 6,
        revision: 2,
        warehouseId: null,
        storageLocationId: null,
      });

      expect(
        positions.every(
          (p) => p.warehouseId === null && p.storageLocationId === null,
        ),
      ).toBe(true);

      expect(positions.reduce((sum, p) => sum + p.quantity, 0)).toBe(10);

      expect(
        await tx.inventoryPhysicalEffect.count({
          where: { companyId },
        }),
      ).toBe(2);

      expect(
        await tx.inventoryPhysicalEffectLine.count({
          where: { companyId },
        }),
      ).toBe(3);
    });
  });
});
