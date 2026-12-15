import { act, cleanup, renderHook } from '@testing-library/react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '@/services/api';

import type { Purchase, PurchaseReceipt } from '../types';

import { usePurchaseReceipts } from './usePurchaseReceipts';

vi.mock('@/services/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('@/services/errors', () => ({
  getApiErrorMessage: (_error: unknown, fallbackMessage: string) =>
    fallbackMessage,
}));

const purchase: Purchase = {
  id: 'purchase-1',
  folio: 'OC-0001',
  status: 'CONFIRMED',
  receiptProgress: {
    orderedUnits: 10,
    receivedUnits: 4,
    pendingUnits: 6,
    orderedLines: 1,
    completedLines: 0,
  },
  subtotal: 1000,
  iva: 160,
  total: 1160,
  createdAt: '2026-07-30T18:00:00.000Z',
  supplier: {
    id: 'supplier-1',
    name: 'Proveedor médico',
  },
  items: [
    {
      id: 'purchase-item-1',
      productId: 'product-1',
      quantity: 10,
      price: 100,
      subtotal: 1000,
      product: {
        id: 'product-1',
        sku: 'MED-001',
        name: 'Producto médico',
        inventoryTracking: 'QUANTITY',
        lotTracking: 'OPTIONAL',
      },
    },
  ],
};

const previousReceipt: PurchaseReceipt = {
  id: 'receipt-1',
  purchaseId: 'purchase-1',
  folio: 'RC-0001',
  receivedAt: '2026-07-30T19:00:00.000Z',
  receivedBy: 'user-1',
  notes: 'Primera recepción parcial',
  receivedByUser: {
    id: 'user-1',
    firstName: 'Leonardo',
    lastName: 'Garnica',
    email: 'admin@example.com',
  },
  items: [
    {
      id: 'receipt-item-1',
      purchaseItemId: 'purchase-item-1',
      productId: 'product-1',
      quantityReceived: 4,
      lotNumber: 'LOTE-001',
      expirationDate: '2028-12-31T00:00:00.000Z',
      unitCost: 100,
      batchId: 'batch-1',
      product: {
        id: 'product-1',
        sku: 'MED-001',
        name: 'Producto médico',
      },
      batch: {
        id: 'batch-1',
        lotNumber: 'LOTE-001',
        expirationDate: '2028-12-31T00:00:00.000Z',
        initialQuantity: 4,
        availableQuantity: 4,
        unitCost: 100,
      },
    },
  ],
};

const firstIdempotencyKey = '11111111-1111-4111-8111-111111111111';
const secondIdempotencyKey = '22222222-2222-4222-8222-222222222222';

const noneLotPurchase: Purchase = {
  ...purchase,
  items: [
    {
      ...purchase.items[0],
      product: {
        ...purchase.items[0].product,
        sku: 'NOLOT-001',
        name: 'Producto sin lote',
        lotTracking: 'NONE',
      },
    },
  ],
};

const requiredLotPurchase: Purchase = {
  ...purchase,
  items: [
    {
      ...purchase.items[0],
      product: {
        ...purchase.items[0].product,
        sku: 'LOT-REQUIRED',
        name: 'Producto con lote requerido',
        lotTracking: 'REQUIRED',
      },
    },
  ],
};

function setupHook(
  purchaseReceipts: PurchaseReceipt[] = [previousReceipt],
  receiptHistoryReady = true,
) {
  const onReceiptCreated = vi.fn().mockResolvedValue(undefined);

  const hook = renderHook(() =>
    usePurchaseReceipts({
      purchaseReceipts,
      receiptHistoryReady,
      onReceiptCreated,
    }),
  );

  return {
    ...hook,
    onReceiptCreated,
  };
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

describe('usePurchaseReceipts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.post).mockReset();
    vi.mocked(api.get)
      .mockReset()
      .mockResolvedValue({ data: { authority: 'LEGACY' } } as never);
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      firstIdempotencyKey,
    );

    consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    vi.restoreAllMocks();
    cleanup();
  });

  describe('INV-V2-08 localized receipt destination', () => {
    const warehouseA = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Almacen A',
      locations: [{
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        name: 'Estante A',
      }],
    };

    const warehouseB = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Almacen B',
      locations: [],
    };

    const capability = {
      enabled: true,
      warehouses: [warehouseA, warehouseB],
    };

    beforeEach(() => {
      vi.mocked(api.get).mockResolvedValue({
        data: {
          authority: 'PHYSICAL',
          localizedReceipt: capability,
        },
      } as never);

      vi.mocked(api.post).mockResolvedValue({
        data: {
          id: 'localized-receipt',
          folio: 'REC-V2',
        },
      } as never);
    });

    it.each([
      undefined,
      { enabled: false, warehouses: [warehouseA] },
      { enabled: true, warehouses: null },
      { enabled: true, warehouses: [{ id: 'invalid' }] },
    ])('fails closed for unavailable capability: %j', async (value) => {
      vi.mocked(api.get).mockResolvedValue({
        data: {
          authority: 'PHYSICAL',
          localizedReceipt: value,
        },
      } as never);

      const { result } = setupHook([]);

      await act(async () => {
        result.current.openReceiptModal(purchase);
      });

      act(() => {
        result.current.receiptDestination.onWarehouseChange(
          warehouseA.id,
        );
      });

      expect(result.current.receiptDestination.capability).toEqual({
        enabled: false,
        warehouses: [],
      });

      expect(result.current.receiptDestination.warehouseId).toBe('');
    });

    it.each([false, true])(
      'sends the authorized destination with location=%s',
      async (withLocation) => {
        const { result } = setupHook([]);

        await act(async () => {
          result.current.openReceiptModal(purchase);
        });

        act(() => {
          result.current.receiptDestination.onWarehouseChange(
            warehouseA.id,
          );
          result.current.handleReceiptItemChange(
            'purchase-item-1',
            'quantityReceived',
            '2',
          );
        });

        if (withLocation) {
          act(() => {
            result.current.receiptDestination.onStorageLocationChange(
              warehouseA.locations[0].id,
            );
          });
        }

        await act(async () => {
          await result.current.handleCreateReceipt();
        });

        expect(api.post).toHaveBeenCalledTimes(1);

        expect(api.post).toHaveBeenCalledWith(
          '/purchase-receipts',
          expect.objectContaining({
            purchaseId: purchase.id,
            warehouseId: warehouseA.id,
            storageLocationId: withLocation
              ? warehouseA.locations[0].id
              : undefined,
            items: [
              expect.objectContaining({
                purchaseItemId: 'purchase-item-1',
                quantityReceived: 2,
              }),
            ],
          }),
          {
            headers: {
              'Idempotency-Key': firstIdempotencyKey,
            },
          },
        );

        expect(result.current.receiptDestination.warehouseId).toBe('');
        expect(result.current.receiptDestination.storageLocationId).toBe('');
      },
    );

    it('clears storage when changing warehouse and rejects foreign storage', async () => {
      const { result } = setupHook([]);

      await act(async () => {
        result.current.openReceiptModal(purchase);
      });

      act(() => {
        result.current.receiptDestination.onWarehouseChange(
          warehouseA.id,
        );
      });

      act(() => {
        result.current.receiptDestination.onStorageLocationChange(
          warehouseA.locations[0].id,
        );
      });

      expect(result.current.receiptDestination.storageLocationId)
        .toBe(warehouseA.locations[0].id);

      act(() => {
        result.current.receiptDestination.onWarehouseChange(
          warehouseB.id,
        );
      });

      act(() => {
        result.current.receiptDestination.onStorageLocationChange(
          warehouseA.locations[0].id,
        );
      });

      expect(result.current.receiptDestination.warehouseId)
        .toBe(warehouseB.id);
      expect(result.current.receiptDestination.storageLocationId).toBe('');
    });

    it('blocks submission after capability revocation without legacy fallback', async () => {
      const { result } = setupHook([]);

      await act(async () => {
        result.current.openReceiptModal(purchase);
      });

      act(() => {
        result.current.receiptDestination.onWarehouseChange(
          warehouseA.id,
        );

        result.current.handleReceiptItemChange(
          'purchase-item-1',
          'quantityReceived',
          '2',
        );
      });

      vi.mocked(api.get).mockResolvedValue({
        data: {
          authority: 'PHYSICAL',
          localizedReceipt: {
            enabled: false,
            warehouses: [],
          },
        },
      } as never);

      await act(async () => {
        result.current.retryReceiptAuthority();
      });

      await act(async () => {
        await result.current.handleCreateReceipt();
      });

      expect(api.post).not.toHaveBeenCalled();

      expect(result.current.receiptDestination.warehouseId)
        .toBe(warehouseA.id);

      expect(result.current.receiptFormError)
        .toContain('ya no está autorizado');
    });

    it.each(['ASSET', 'SERIALIZED'] as const)(
      'rejects localized %s before POST',
      async (inventoryTracking) => {
        const current: Purchase = {
          ...purchase,
          items: [{
            ...purchase.items[0],
            product: {
              ...purchase.items[0].product,
              inventoryTracking,
            },
          }],
        };

        const { result } = setupHook([]);

        await act(async () => {
          result.current.openReceiptModal(current);
        });

        act(() => {
          result.current.receiptDestination.onWarehouseChange(
            warehouseA.id,
          );

          result.current.handleReceiptItemChange(
            'purchase-item-1',
            'quantityReceived',
            '2',
          );
        });

        await act(async () => {
          await result.current.handleCreateReceipt();
        });

        expect(api.post).not.toHaveBeenCalled();

        expect(result.current.receiptFormError)
          .toContain('solo admiten productos por cantidad');
      },
    );
  });

  it('no abre la recepción si el historial no está disponible', async () => {
    const { result } = setupHook([], false);

    let opened = true;

    await act(async () => {
      opened = result.current.openReceiptModal(purchase);
    });

    expect(opened).toBe(false);
    expect(result.current.purchaseToReceive).toBeNull();
    expect(result.current.receiptFormItems).toEqual([]);
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
  });

  it('inicia con el formulario cerrado y vacío', async () => {
    const { result } = setupHook();

    expect(result.current.purchaseToReceive).toBeNull();

    expect(result.current.receiptFormItems).toEqual([]);

    expect(result.current.receiptNotes).toBe('');
    expect(result.current.receiptSaving).toBe(false);
    expect(result.current.receiptFormError).toBe('');
    expect(result.current.createdReceipt).toBeNull();
  });

  it('calcula las cantidades recibidas y pendientes', async () => {
    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    expect(result.current.purchaseToReceive).toEqual(purchase);

    expect(result.current.receiptFormItems).toEqual([
      {
        purchaseItemId: 'purchase-item-1',
        productId: 'product-1',
        sku: 'MED-001',
        name: 'Producto médico',
        orderedQuantity: 10,
        receivedQuantity: 4,
        pendingQuantity: 6,
        inventoryTracking: 'QUANTITY',
        lotTracking: 'OPTIONAL',
        quantityReceived: '',
        lotNumber: '',
        expirationDate: '',
      },
    ]);
  });

  it('propaga tracking desde el producto sin solicitar productos aparte', async () => {
    const { result } = setupHook([]);

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    expect(result.current.receiptFormItems[0]).toMatchObject({
      inventoryTracking: 'QUANTITY',
      lotTracking: 'OPTIONAL',
    });
    expect(api.get).toHaveBeenCalledWith('/purchase-receipts/capabilities');
  });

  it('no envía datos de lote stale para una línea NONE', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: {
        id: 'receipt-none',
        folio: 'RC-NONE',
      },
    } as never);

    const { result } = setupHook([]);

    await act(async () => {
      result.current.openReceiptModal(noneLotPurchase);
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '1',
      );
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'lotNumber',
        'STALE-LOT',
      );
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'expirationDate',
        '2029-06-30',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(api.post).toHaveBeenCalledWith(
      '/purchase-receipts',
      {
        purchaseId: 'purchase-1',
        notes: undefined,
        items: [
          {
            purchaseItemId: 'purchase-item-1',
            quantityReceived: 1,
            lotNumber: undefined,
            expirationDate: undefined,
          },
        ],
      },
      expect.anything(),
    );
  });

  it('mantiene la regla REQUIRED cerca de la línea antes de enviar', async () => {
    const { result } = setupHook([]);

    await act(async () => {
      result.current.openReceiptModal(requiredLotPurchase);
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '1',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.receiptFormError).toBe(
      'El producto LOT-REQUIRED requiere número de lote.',
    );
    expect(result.current.receiptFieldErrors).toEqual({
      'purchase-item-1': {
        lotNumber: 'El producto LOT-REQUIRED requiere número de lote.',
      },
    });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('excluye los productos recibidos completamente', async () => {
    const completeReceipt: PurchaseReceipt = {
      ...previousReceipt,
      items: [
        {
          ...previousReceipt.items[0],
          quantityReceived: 10,
        },
      ],
    };

    const { result } = setupHook([completeReceipt]);

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    expect(result.current.receiptFormItems).toEqual([]);
  });

  it('muestra un error cuando no se captura ninguna cantidad', async () => {
    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.receiptFormError).toBe(
      'Captura la cantidad recibida de al menos un producto.',
    );

    expect(api.post).not.toHaveBeenCalled();
  });

  it('rechaza una cantidad mayor que la pendiente', async () => {
    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '7',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.receiptFormError).toBe(
      'La cantidad de Producto médico debe ser un entero entre 1 y 6.',
    );

    expect(api.post).not.toHaveBeenCalled();
  });

  it('rechaza una fecha de caducidad sin número de lote', async () => {
    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );

      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'expirationDate',
        '2029-06-30',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.receiptFormError).toBe(
      'Captura el número de lote de Producto médico para registrar su caducidad.',
    );

    expect(api.post).not.toHaveBeenCalled();
  });

  it('registra la recepción, conserva su identidad y reinicia el formulario', async () => {
    const { result, onReceiptCreated } = setupHook();

    vi.mocked(api.post).mockResolvedValue({
      data: {
        id: 'receipt-2',
        folio: 'RC-0002',
      },
    } as never);

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );

      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'lotNumber',
        'LOTE-002',
      );

      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'expirationDate',
        '2029-06-30',
      );

      result.current.handleReceiptNotesChange(
        'Recepción desde prueba unitaria',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(api.post).toHaveBeenCalledWith(
      '/purchase-receipts',
      {
        purchaseId: 'purchase-1',
        notes: 'Recepción desde prueba unitaria',
        items: [
          {
            purchaseItemId: 'purchase-item-1',
            quantityReceived: 2,
            lotNumber: 'LOTE-002',
            expirationDate: '2029-06-30',
          },
        ],
      },
      {
        headers: {
          'Idempotency-Key': firstIdempotencyKey,
        },
      },
    );

    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty(
      'idempotencyKey',
    );

    expect(onReceiptCreated).toHaveBeenCalledTimes(1);

    expect(result.current.purchaseToReceive).toBeNull();

    expect(result.current.receiptFormItems).toEqual([]);

    expect(result.current.receiptNotes).toBe('');
    expect(result.current.receiptFormError).toBe('');
    expect(result.current.receiptSaving).toBe(false);
    expect(result.current.createdReceipt).toEqual({
      id: 'receipt-2',
      folio: 'RC-0002',
    });
  });

  it('reutiliza la misma clave al reintentar después de un error', async () => {
    const { result } = setupHook();

    vi.mocked(api.post)
      .mockRejectedValueOnce(new Error('Error transitorio'))
      .mockResolvedValueOnce({
        data: {
          id: 'receipt-retry',
          folio: 'RC-RETRY',
        },
      } as never);

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.createdReceipt).toBeNull();
    expect(result.current.receiptFormItems[0].quantityReceived).toBe('2');

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(api.post).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.post).mock.calls[0]?.[2]).toEqual({
      headers: {
        'Idempotency-Key': firstIdempotencyKey,
      },
    });
    expect(vi.mocked(api.post).mock.calls[1]?.[2]).toEqual({
      headers: {
        'Idempotency-Key': firstIdempotencyKey,
      },
    });
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(result.current.createdReceipt).toEqual({
      id: 'receipt-retry',
      folio: 'RC-RETRY',
    });
  });

  it('genera otra clave después de completar y abrir una nueva recepción', async () => {
    vi.mocked(globalThis.crypto.randomUUID)
      .mockReset()
      .mockReturnValueOnce(firstIdempotencyKey)
      .mockReturnValueOnce(secondIdempotencyKey);

    const { result } = setupHook();

    vi.mocked(api.post).mockResolvedValue({
      data: {
        id: 'receipt-success',
        folio: 'RC-SUCCESS',
      },
    } as never);

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });
    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });
    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    await act(async () => {
      result.current.closeReceiptModal();
    });

    expect(result.current.createdReceipt).toBeNull();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    expect(result.current.receiptFormItems[0].quantityReceived).toBe('');
    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '1',
      );
    });
    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(vi.mocked(api.post).mock.calls[0]?.[2]).toEqual({
      headers: {
        'Idempotency-Key': firstIdempotencyKey,
      },
    });
    expect(vi.mocked(api.post).mock.calls[1]?.[2]).toEqual({
      headers: {
        'Idempotency-Key': secondIdempotencyKey,
      },
    });
  });

  it('bloquea un segundo envío mientras el primero sigue pendiente', async () => {
    let resolvePost: ((value: unknown) => void) | undefined;

    const pendingPost = new Promise((resolve) => {
      resolvePost = resolve;
    });

    vi.mocked(api.post).mockReturnValue(pendingPost as never);

    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });
    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });

    let firstSubmission: Promise<void> | undefined;
    let secondSubmission: Promise<void> | undefined;

    await act(async () => {
      firstSubmission = result.current.handleCreateReceipt();
      secondSubmission = result.current.handleCreateReceipt();
    });

    expect(api.post).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePost?.({
        data: {
          id: 'receipt-pending',
          folio: 'RC-PENDING',
        },
      });

      await Promise.all([firstSubmission, secondSubmission]);
    });

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(result.current.createdReceipt).toEqual({
      id: 'receipt-pending',
      folio: 'RC-PENDING',
    });
  });

  it('mantiene abierto el formulario cuando el backend falla', async () => {
    const { result, onReceiptCreated } = setupHook();

    vi.mocked(api.post).mockRejectedValue(new Error('Error del servidor'));

    await act(async () => {
      result.current.openReceiptModal(purchase);
    });

    await act(async () => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(result.current.receiptFormError).toBe(
      'No fue posible registrar la recepción.',
    );

    expect(result.current.purchaseToReceive).toEqual(purchase);

    expect(result.current.receiptFormItems[0].quantityReceived).toBe('2');

    expect(onReceiptCreated).not.toHaveBeenCalled();

    expect(result.current.receiptSaving).toBe(false);
    expect(result.current.createdReceipt).toBeNull();
  });

  it('descarta un intento cancelado y usa otra clave al reabrir', async () => {
    vi.mocked(globalThis.crypto.randomUUID)
      .mockReset()
      .mockReturnValueOnce(firstIdempotencyKey)
      .mockReturnValueOnce(secondIdempotencyKey);
    vi.mocked(api.post).mockResolvedValue({
      data: {
        id: 'receipt-after-cancel',
        folio: 'RC-AFTER-CANCEL',
      },
    } as never);

    const { result } = setupHook();

    await act(async () => {
      result.current.openReceiptModal(purchase);
      result.current.handleReceiptNotesChange('Intento cancelado');
      result.current.closeReceiptModal();
    });

    expect(result.current.purchaseToReceive).toBeNull();
    expect(result.current.receiptNotes).toBe('');

    await act(async () => {
      result.current.openReceiptModal(purchase);
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '1',
      );
    });

    await act(async () => {
      await result.current.handleCreateReceipt();
    });

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.post).mock.calls[0]?.[2]).toEqual({
      headers: {
        'Idempotency-Key': secondIdempotencyKey,
      },
    });
  });
});

describe('OX-PUR-05 — autoridad y trazabilidad opcional', () => {
  beforeEach(() => {
    vi.mocked(api.get)
      .mockReset()
      .mockResolvedValue({ data: { authority: 'PHYSICAL' } } as never);
    vi.mocked(api.post)
      .mockReset()
      .mockResolvedValue({
        data: { id: 'receipt-new', folio: 'REC-NEW' },
      } as never);
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      firstIdempotencyKey,
    );
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each(['NONE', 'OPTIONAL', 'REQUIRED'] as const)(
    'PHYSICAL QUANTITY %s conserva cada combinación exacta de lote/fecha',
    async (lotTracking) => {
      for (const [lotNumber, expirationDate] of [
        ['', ''],
        ['', '2029-06-30'],
        ['REAL-001', ''],
        ['REAL-001', '2029-06-30'],
      ]) {
        vi.mocked(api.post).mockClear();
        const { result, unmount } = setupHook([]);
        const currentPurchase = {
          ...purchase,
          items: [
            {
              ...purchase.items[0],
              product: { ...purchase.items[0].product, lotTracking },
            },
          ],
        };
        await act(async () => {
          result.current.openReceiptModal(currentPurchase);
        });
        expect(result.current.receiptAuthority).toBe('PHYSICAL');
        act(() => {
          result.current.handleReceiptItemChange(
            'purchase-item-1',
            'quantityReceived',
            '2',
          );
          result.current.handleReceiptItemChange(
            'purchase-item-1',
            'lotNumber',
            lotNumber,
          );
          result.current.handleReceiptItemChange(
            'purchase-item-1',
            'expirationDate',
            expirationDate,
          );
          result.current.setSupplierDocumentType('FACTURA');
          result.current.setSupplierDocumentNumber(' FAC-123 ');
        });
        expect(result.current.receiptFormItems[0]).toMatchObject({
          lotNumber,
          expirationDate,
        });
        await act(async () => {
          await result.current.handleCreateReceipt();
        });
        expect(api.post).toHaveBeenCalledExactlyOnceWith(
          '/purchase-receipts',
          {
            purchaseId: 'purchase-1',
            notes: undefined,
            supplierDocumentType: 'FACTURA',
            supplierDocumentNumber: 'FAC-123',
            items: [
              {
                purchaseItemId: 'purchase-item-1',
                quantityReceived: 2,
                lotNumber: lotNumber || undefined,
                expirationDate: expirationDate || undefined,
              },
            ],
          },
          { headers: { 'Idempotency-Key': firstIdempotencyKey } },
        );
        unmount();
      }
    },
  );

  it.each(['ASSET', 'SERIALIZED'] as const)(
    'PHYSICAL no flexibiliza %s REQUIRED',
    async (inventoryTracking) => {
      const { result } = setupHook([]);
      const current = {
        ...requiredLotPurchase,
        items: [
          {
            ...requiredLotPurchase.items[0],
            product: {
              ...requiredLotPurchase.items[0].product,
              inventoryTracking,
            },
          },
        ],
      };
      await act(async () => {
        result.current.openReceiptModal(current);
      });
      act(() => {
        result.current.handleReceiptItemChange(
          'purchase-item-1',
          'quantityReceived',
          '1',
        );
      });
      await act(async () => {
        await result.current.handleCreateReceipt();
      });
      expect(api.post).not.toHaveBeenCalled();
      expect(
        result.current.receiptFieldErrors['purchase-item-1'].lotNumber,
      ).toContain('requiere número de lote');
    },
  );

  it.each([{ authority: 'CUTOVER' }, {}, { authority: 'physical' }])(
    'rechaza capacidades inválidas: %j',
    async (data) => {
      vi.mocked(api.get).mockResolvedValue({ data } as never);
      const { result } = setupHook([]);
      await act(async () => {
        result.current.openReceiptModal(purchase);
      });
      act(() => {
        result.current.handleReceiptItemChange(
          'purchase-item-1',
          'quantityReceived',
          '1',
        );
      });
      await act(async () => {
        await result.current.handleCreateReceipt();
      });
      expect(result.current.receiptAuthority).toBeNull();
      expect(result.current.receiptAuthorityError).not.toBe('');
      expect(api.post).not.toHaveBeenCalled();
    },
  );

  it('bloquea carga/CUTOVER, reintenta sin perder datos ni key y descarta respuestas tras cerrar', async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(api.get).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }) as never,
    );
    const { result } = setupHook([]);
    act(() => {
      result.current.openReceiptModal(purchase);
    });
    act(() => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });
    await act(async () => {
      await result.current.handleCreateReceipt();
    });
    expect(api.post).not.toHaveBeenCalled();
    act(() => {
      result.current.closeReceiptModal();
    });
    await act(async () => {
      resolve({ data: { authority: 'PHYSICAL' } });
    });
    expect(result.current.receiptAuthority).toBeNull();
    vi.mocked(api.get).mockRejectedValueOnce({
      response: { status: 503, data: { code: 'CUTOVER_FROZEN' } },
    });
    await act(async () => {
      result.current.openReceiptModal(purchase);
    });
    expect(result.current.receiptAuthorityError).not.toBe('');
    act(() => {
      result.current.handleReceiptItemChange(
        'purchase-item-1',
        'quantityReceived',
        '2',
      );
    });
    await act(async () => {
      result.current.retryReceiptAuthority();
    });
    expect(result.current.receiptAuthority).toBe('PHYSICAL');
    expect(result.current.receiptFormItems[0].quantityReceived).toBe('2');
    await act(async () => {
      await result.current.handleCreateReceipt();
    });
    expect(vi.mocked(api.post).mock.calls[0]?.[2]).toEqual({
      headers: { 'Idempotency-Key': firstIdempotencyKey },
    });
  });
});
