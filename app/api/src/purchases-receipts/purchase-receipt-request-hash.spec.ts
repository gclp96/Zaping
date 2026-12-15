import { CreatePurchaseReceiptDto } from './dto/create-purchase-receipt.dto';
import { createPurchaseReceiptRequestHash } from './purchase-receipt-request-hash';

const firstItem = {
  purchaseItemId: '11111111-1111-4111-8111-111111111111',
  quantityReceived: 2,
  lotNumber: 'LOTE-001',
  expirationDate: '2029-06-30',
};

const secondItem = {
  purchaseItemId: '22222222-2222-4222-8222-222222222222',
  quantityReceived: 3,
};

function createDto(
  overrides: Partial<CreatePurchaseReceiptDto> = {},
): CreatePurchaseReceiptDto {
  return {
    purchaseId: '33333333-3333-4333-8333-333333333333',
    notes: 'Recepción inicial',
    items: [firstItem, secondItem],
    ...overrides,
  };
}

describe('createPurchaseReceiptRequestHash', () => {
  const warehouseId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const storageLocationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('preserves the historical V1 golden hash', () => {
    expect(createPurchaseReceiptRequestHash(createDto())).toBe(
      '2939166546340c53ff029a0e01b70cbb05a75f150f4ceb73791e902433bf2498',
    );
  });

  it('preserves V1 when both destination fields are null', () => {
    expect(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId: null,
          storageLocationId: null,
        }),
      ),
    ).toBe(createPurchaseReceiptRequestHash(createDto()));
  });

  it('separates localized V2 from legacy V1', () => {
    expect(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId,
        }),
      ),
    ).not.toBe(createPurchaseReceiptRequestHash(createDto()));
  });

  it('includes warehouse identity in V2', () => {
    expect(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId,
        }),
      ),
    ).not.toBe(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId: storageLocationId,
        }),
      ),
    );
  });

  it('includes storage location identity in V2', () => {
    expect(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId,
          storageLocationId,
        }),
      ),
    ).not.toBe(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId,
        }),
      ),
    );
  });

  it('canonicalizes destination UUIDs', () => {
    expect(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId: warehouseId.toUpperCase(),
          storageLocationId: storageLocationId.toUpperCase(),
        }),
      ),
    ).toBe(
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId,
          storageLocationId,
        }),
      ),
    );
  });

  it('rejects storage location without warehouse', () => {
    expect(() =>
      createPurchaseReceiptRequestHash(
        createDto({
          storageLocationId,
        }),
      ),
    ).toThrow();
  });

  it('rejects invalid warehouse identity', () => {
    expect(() =>
      createPurchaseReceiptRequestHash(
        createDto({
          warehouseId: 'invalid',
        }),
      ),
    ).toThrow();
  });

  it('genera el mismo hash para el mismo payload', () => {
    expect(createPurchaseReceiptRequestHash(createDto())).toBe(
      createPurchaseReceiptRequestHash(createDto()),
    );
  });

  it('ignora el orden de las partidas', () => {
    const reorderedDto = createDto({
      items: [secondItem, firstItem],
    });

    expect(createPurchaseReceiptRequestHash(reorderedDto)).toBe(
      createPurchaseReceiptRequestHash(createDto()),
    );
  });

  it('normaliza notas, lote y representaciones equivalentes de caducidad', () => {
    const normalizedDto = createDto();
    const equivalentDto = createDto({
      notes: '  Recepción inicial  ',
      items: [
        {
          ...firstItem,
          lotNumber: '  LOTE-001  ',
          expirationDate: '2029-06-30T00:00:00.000Z',
        },
        secondItem,
      ],
    });

    expect(createPurchaseReceiptRequestHash(equivalentDto)).toBe(
      createPurchaseReceiptRequestHash(normalizedDto),
    );
  });

  it('cambia cuando cambia una cantidad significativa', () => {
    const changedDto = createDto({
      items: [
        {
          ...firstItem,
          quantityReceived: 4,
        },
        secondItem,
      ],
    });

    expect(createPurchaseReceiptRequestHash(changedDto)).not.toBe(
      createPurchaseReceiptRequestHash(createDto()),
    );
  });

  it('cambia cuando cambia la compra', () => {
    const changedDto = createDto({
      purchaseId: '44444444-4444-4444-8444-444444444444',
    });

    expect(createPurchaseReceiptRequestHash(changedDto)).not.toBe(
      createPurchaseReceiptRequestHash(createDto()),
    );
  });
});
