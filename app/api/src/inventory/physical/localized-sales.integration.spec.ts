import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  DocumentStatus,
  InventoryPosition,
  Prisma,
  ProductInventoryTracking,
  ProductLotTracking,
} from '@prisma/client';

import { authorizeBranchInTransaction } from '../../branch-access/transactional-branch-authorization';

import { PrismaService } from '../../prisma/prisma.service';
import { SalesService } from '../../sales/sales.service';
import { SalesFolioService } from '../../sales/sales-folio.service';

import { InventoryAuthorityTransactionService } from './inventory-authority-transaction.service';

import { InventoryCompatibilityProjectionService } from './inventory-compatibility-projection.service';

import { InventoryCompatibilityHistoryService } from './inventory-compatibility-history.service';

import { PhysicalInventoryService } from './physical-inventory.service';

import { SalesPhysicalSourceResolver } from './sales-physical-source-resolver';

import { SalesPhysicalIntegrationService } from './sales-physical-integration.service';

import { SalesLegacyClassifier } from './sales-legacy-classifier';

import { SaleEffectEvidence } from './sales-physical-evidence';

import { LocalizedOutboundInput } from './localized-outbound-evidence';

import { localizedOutboundHash } from './localized-outbound.contract';

import { LocalizedSaleOutboundInput } from './localized-sale-selection';

jest.mock('../../branch-access/transactional-branch-authorization');

const authorize = jest.mocked(authorizeBranchInTransaction);

type FixtureOptions = {
  quote?: boolean;
  authority?: 'LEGACY' | 'PHYSICAL';
  tracking?: ProductInventoryTracking;
};

function fixture(options: FixtureOptions = {}) {
  const companyId = randomUUID();
  const actorId = randomUUID();
  const warehouseId = randomUUID();
  const productId = randomUUID();
  const customerId = randomUUID();
  const saleId = randomUUID();
  const quoteId = randomUUID();
  const effectId = randomUUID();
  const itemId = randomUUID();

  let status: DocumentStatus = DocumentStatus.DRAFT;

  let converted = false;
  let stock = 48;

  let effect: SaleEffectEvidence | null = null;

  const first: InventoryPosition = {
    id: randomUUID(),
    companyId,
    productId,
    inventoryBatchId: '11111111-1111-4111-8111-111111111111',
    warehouseId,
    storageLocationId: randomUUID(),
    expirationDate: null,
    state: 'AVAILABLE',
    contextType: null,
    contextId: null,
    quantity: 24,
    revision: 7,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const second: InventoryPosition = {
    ...first,
    id: randomUUID(),
    inventoryBatchId: '22222222-2222-4222-8222-222222222222',
    storageLocationId: randomUUID(),
    revision: 3,
  };

  const positions = [first, second];

  const product = {
    id: productId,
    companyId,
    name: 'Catéter',
    price: 100,
    cost: 60,
    inventoryTracking: options.tracking ?? ProductInventoryTracking.QUANTITY,
    lotTracking: ProductLotTracking.REQUIRED,
    isActive: true,
  };

  const item = {
    id: itemId,
    productId,
    quantity: 10,
    price: 100,
    subtotal: 1000,
  };

  const quote = () => ({
    id: quoteId,
    companyId,
    customerId,
    status: DocumentStatus.CONFIRMED,
    convertedToSale: converted,
    folio: 'COT-001',
    subtotal: 1000,
    iva: 160,
    total: 1160,
    items: [item],
  });

  const sale = () => ({
    id: saleId,
    companyId,
    customerId,
    quoteId: options.quote ? quoteId : null,
    quote: options.quote ? quote() : null,
    status,
    folio: 'V-000001',
    subtotal: 1000,
    iva: 160,
    total: 1160,
    items: [
      {
        ...item,
        product,
      },
    ],
  });

  const input: LocalizedSaleOutboundInput = {
    warehouseId,
    allocations: [
      {
        productId,
        sources: [
          {
            positionId: first.id,
            quantity: 6,
            expectedRevision: 7,
          },
          {
            positionId: second.id,
            quantity: 4,
            expectedRevision: 3,
          },
        ],
      },
    ],
  };

  const dto = {
    customerId,
    items: [
      {
        productId,
        quantity: 10,
      },
    ],
  };

  const updateSale = jest.fn(() => {
    status = DocumentStatus.CONFIRMED;
    return Promise.resolve({ count: 1 });
  });

  const createSale = jest.fn((args: Prisma.SaleCreateArgs) => {
    status = args.data.status ?? DocumentStatus.DRAFT;

    return Promise.resolve(sale());
  });

  const convertQuote = jest.fn(() => {
    converted = true;
    return Promise.resolve({ count: 1 });
  });

  const createMovement = jest.fn().mockResolvedValue({ id: randomUUID() });

  const findProducts = jest.fn(() =>
    Promise.resolve([
      {
        ...product,
        stock,
      },
    ]),
  );

  const findCustomer = jest.fn().mockResolvedValue({
    id: customerId,
    companyId,
    isActive: true,
  });

  const tx = {
    $queryRaw: jest.fn(() =>
      Promise.resolve([
        {
          status: 'CONFIRMED',
          convertedToSale: converted,
          saleId: converted ? saleId : null,
        },
      ]),
    ),

    user: {
      findFirst: jest.fn().mockResolvedValue({
        id: actorId,
        role: 'SALES',
        isActive: true,
      }),
    },

    customer: {
      findFirst: findCustomer,
    },

    product: {
      findMany: findProducts,
    },

    sale: {
      findFirst: jest.fn(() => Promise.resolve(sale())),
      updateMany: updateSale,
      create: createSale,
    },

    quote: {
      findFirst: jest.fn(() =>
        Promise.resolve({
          ...quote(),
          sale: null,
        }),
      ),
      updateMany: convertQuote,
    },

    inventoryPosition: {
      findMany: jest.fn().mockResolvedValue(positions),
    },

    inventoryPhysicalEffect: {
      findUnique: jest.fn(() => Promise.resolve(effect)),
    },

    inventoryPhysicalEffectLine: {
      findMany: jest.fn(() => Promise.resolve(effect?.lines ?? [])),
    },

    inventoryMovement: {
      create: createMovement,
    },
  } as unknown as Prisma.TransactionClient;

  const debitLocalizedOutbound = jest.fn(
    (_tx: Prisma.TransactionClient, outbound: LocalizedOutboundInput) => {
      const request = outbound.request;

      if (request.operation.kind !== 'DEFINITIVE_OUT') {
        throw new Error('Unexpected operation');
      }

      const lines = request.operation.debits.map((debit, index) => {
        const position = positions.find((p) => p.id === debit.sourceId);

        if (!position) {
          throw new Error('Unknown position');
        }

        return {
          id: randomUUID(),
          companyId,
          effectId,
          positionId: position.id,
          sequence: index + 1,
          delta: -debit.quantity,
          quantityBefore: position.quantity,
          quantityAfter: position.quantity - debit.quantity,
          revisionBefore: position.revision,
          revisionAfter: position.revision + 1,
          position,
        };
      });

      const header: SaleEffectEvidence = {
        id: effectId,
        companyId,
        actorId: request.actorId,
        originType: request.origin.type,
        originId: request.origin.id,
        originOperation: request.origin.operation,
        kind: 'DEFINITIVE_OUT',
        reason: request.reason ?? null,
        requestHash: localizedOutboundHash(request, warehouseId, positions),
        lineCount: lines.length,
        occurredAt: new Date(),
        createdAt: new Date(),
        lines,
      };

      effect = header;

      return Promise.resolve({
        replay: false,
        effect: header,
        projectionDeltas: [
          {
            productId,
            ownedDelta: -10,
          },
        ],
      });
    },
  );

  const applyProjection = jest.fn(() => {
    stock -= 10;
    return Promise.resolve();
  });

  const allocateFolio = jest.fn().mockResolvedValue('V-000001');

  const resolveLegacy = jest.fn();

  const authority = {
    run: jest.fn(
      (
        _companyId: string,
        action: (
          tx: Prisma.TransactionClient,
          authority: 'LEGACY' | 'PHYSICAL',
        ) => Promise<unknown>,
      ) => action(tx, options.authority ?? 'PHYSICAL'),
    ),
  } as unknown as InventoryAuthorityTransactionService;

  const prisma = {
    customer: {
      findFirst: findCustomer,
    },
    product: {
      findMany: findProducts,
    },
    $transaction: jest.fn(
      (action: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        action(tx),
    ),
  } as unknown as PrismaService;

  const folios = {
    allocateNextAvailableFolio: allocateFolio,
  } as unknown as SalesFolioService;

  const integration = new SalesPhysicalIntegrationService(
    prisma,
    folios,
    {
      resolve: resolveLegacy,
    } as unknown as SalesPhysicalSourceResolver,
    {
      debitLocalizedOutbound,
    } as unknown as PhysicalInventoryService,
    {
      apply: applyProjection,
    } as unknown as InventoryCompatibilityProjectionService,
    new InventoryCompatibilityHistoryService(),
    authority,
    {
      assertNoMembership: jest.fn().mockResolvedValue(undefined),
    } as unknown as SalesLegacyClassifier,
  );

  const sales = new SalesService(prisma, folios, integration);

  return {
    companyId,
    actorId,
    warehouseId,
    productId,
    saleId,
    quoteId,
    positions,
    input,
    dto,
    integration,
    sales,
    updateSale,
    createSale,
    convertQuote,
    createMovement,
    debitLocalizedOutbound,
    applyProjection,
    allocateFolio,
    resolveLegacy,
    approve: () =>
      integration.approveLocalized(companyId, actorId, saleId, input),
  };
}

describe('INV-V2-09 localized sales integration', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    authorize.mockResolvedValue(undefined);
  });

  it('confirms a sale and writes history by batch', async () => {
    const f = fixture();

    const result = await f.approve();

    expect(result.status).toBe('CONFIRMED');
    expect(f.updateSale).toHaveBeenCalledTimes(1);
    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
    expect(f.applyProjection).toHaveBeenCalledTimes(1);
    expect(f.resolveLegacy).not.toHaveBeenCalled();

    expect(f.createMovement).toHaveBeenCalledTimes(2);

    expect(f.createMovement).toHaveBeenNthCalledWith(1, {
      data: {
        companyId: f.companyId,
        productId: f.productId,
        batchId: f.positions[0].inventoryBatchId,
        movementType: 'OUT',
        quantity: 6,
        balance: 42,
        unitCost: 60,
        referenceType: 'SALE',
        referenceId: f.saleId,
        createdBy: f.actorId,
        notes: 'Venta aprobada V-000001',
      },
    });

    expect(f.createMovement).toHaveBeenNthCalledWith(2, {
      data: {
        companyId: f.companyId,
        productId: f.productId,
        batchId: f.positions[1].inventoryBatchId,
        movementType: 'OUT',
        quantity: 4,
        balance: 38,
        unitCost: 60,
        referenceType: 'SALE',
        referenceId: f.saleId,
        createdBy: f.actorId,
        notes: 'Venta aprobada V-000001',
      },
    });
  });

  it('converts a quote using explicit allocations', async () => {
    const f = fixture({ quote: true });

    const result = await f.integration.createFromQuoteLocalized(
      f.companyId,
      f.actorId,
      f.quoteId,
      f.input,
    );

    expect(result.status).toBe('CONFIRMED');
    expect(f.convertQuote).toHaveBeenCalledTimes(1);
    expect(f.allocateFolio).toHaveBeenCalledTimes(1);
    expect(f.createSale).toHaveBeenCalledTimes(1);
    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
    expect(f.resolveLegacy).not.toHaveBeenCalled();

    await f.integration.createFromQuoteLocalized(
      f.companyId,
      f.actorId,
      f.quoteId,
      f.input,
    );

    expect(f.allocateFolio).toHaveBeenCalledTimes(1);
    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('replays using historical revisions', async () => {
    const f = fixture();

    await f.approve();

    f.positions[0].quantity = 1;
    f.positions[0].revision = 25;
    f.positions[1].quantity = 2;
    f.positions[1].revision = 26;

    const result = await f.approve();

    expect(result.status).toBe('CONFIRMED');
    expect(f.updateSale).toHaveBeenCalledTimes(1);
    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
    expect(f.createMovement).toHaveBeenCalledTimes(2);
  });

  it('rejects a changed allocation on replay', async () => {
    const f = fixture();

    await f.approve();

    f.input.allocations[0].sources[0].quantity = 5;
    f.input.allocations[0].sources[1].quantity = 5;

    await expect(f.approve()).rejects.toMatchObject({
      code: 'SALE_PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('reauthorizes persisted sources during replay', async () => {
    const f = fixture();

    await f.approve();

    authorize
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ForbiddenException());

    await expect(f.approve()).rejects.toBeInstanceOf(ForbiddenException);

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('rejects replay by another actor', async () => {
    const f = fixture();

    await f.approve();

    await expect(
      f.integration.approveLocalized(
        f.companyId,
        randomUUID(),
        f.saleId,
        f.input,
      ),
    ).rejects.toMatchObject({
      code: 'SALE_PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('rejects legacy replay of a localized sale', async () => {
    const f = fixture();

    await f.approve();

    await expect(
      f.integration.approve(f.companyId, f.actorId, f.saleId),
    ).rejects.toMatchObject({
      code: 'SALE_PHYSICAL_EFFECT_MISMATCH',
    });

    expect(f.debitLocalizedOutbound).toHaveBeenCalledTimes(1);
  });

  it('rejects allocation totals different from the sale', async () => {
    const f = fixture();

    f.input.allocations[0].sources[0].quantity = 7;

    await expect(f.approve()).rejects.toMatchObject({
      code: 'SALE_PHYSICAL_SOURCE_INVALID',
    });

    expect(f.updateSale).not.toHaveBeenCalled();
    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
  });

  it('rejects an incorrect product allocation', async () => {
    const f = fixture();

    f.input.allocations[0].productId = randomUUID();

    await expect(f.approve()).rejects.toMatchObject({
      code: 'SALE_PHYSICAL_SOURCE_INVALID',
    });

    expect(f.updateSale).not.toHaveBeenCalled();
    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
  });

  it('allows required-lot localized drafts', async () => {
    const f = fixture();

    const result = await f.sales.createLocalizedDraft(
      f.companyId,
      f.actorId,
      f.warehouseId,
      f.dto,
    );

    expect(result.status).toBe('DRAFT');
    expect(f.createSale).toHaveBeenCalledTimes(1);

    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
    expect(f.createMovement).not.toHaveBeenCalled();
  });

  it('keeps required-lot generic drafts blocked', async () => {
    const f = fixture();

    await expect(f.sales.create(f.companyId, f.dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(f.createSale).not.toHaveBeenCalled();
  });

  it.each([
    ProductInventoryTracking.ASSET,
    ProductInventoryTracking.SERIALIZED,
  ])('rejects localized drafts with %s tracking', async (tracking) => {
    const f = fixture({ tracking });

    await expect(
      f.sales.createLocalizedDraft(
        f.companyId,
        f.actorId,
        f.warehouseId,
        f.dto,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.createSale).not.toHaveBeenCalled();
  });

  it('does not fall back to legacy authority', async () => {
    const f = fixture({ authority: 'LEGACY' });

    await expect(f.approve()).rejects.toThrow();

    expect(f.updateSale).not.toHaveBeenCalled();
    expect(f.debitLocalizedOutbound).not.toHaveBeenCalled();
    expect(f.resolveLegacy).not.toHaveBeenCalled();
  });
});
