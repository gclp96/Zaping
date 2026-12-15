import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ReceiptDestinationFields from './ReceiptDestinationFields';

afterEach(cleanup);

describe('ReceiptDestinationFields', () => {
  const warehouse = {
    id: 'warehouse-1',
    name: 'Almacén Hermosillo',
    locations: [
      { id: 'location-1', name: 'Estante A' },
    ],
  };

  it('fails closed without a server capability', () => {
    render(<ReceiptDestinationFields saving={false} />);

    expect(
      (screen.getByLabelText('Almacén') as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByLabelText(
          'Ubicación interna (opcional)',
        ) as HTMLSelectElement
      ).disabled,
    ).toBe(true);
  });

  it('does not expose destinations when disabled', () => {
    render(
      <ReceiptDestinationFields
        saving={false}
        destination={{
          capability: {
            enabled: false,
            warehouses: [warehouse],
          },
          warehouseId: '',
          storageLocationId: '',
          onWarehouseChange: vi.fn(),
          onStorageLocationChange: vi.fn(),
        }}
      />,
    );

    expect(
      (screen.getByLabelText('Almacén') as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      screen.queryByText('Almacén Hermosillo'),
    ).toBeNull();
  });

  it('offers only the supplied warehouse and its locations', () => {
    const onWarehouseChange = vi.fn();
    const onStorageLocationChange = vi.fn();

    render(
      <ReceiptDestinationFields
        saving={false}
        destination={{
          capability: {
            enabled: true,
            warehouses: [warehouse],
          },
          warehouseId: warehouse.id,
          storageLocationId: '',
          onWarehouseChange,
          onStorageLocationChange,
        }}
      />,
    );

    expect(
      (screen.getByLabelText('Almacén') as HTMLSelectElement).disabled,
    ).toBe(false);

    fireEvent.change(
      screen.getByLabelText('Ubicación interna (opcional)'),
      { target: { value: 'location-1' } },
    );

    expect(onStorageLocationChange).toHaveBeenCalledWith(
      'location-1',
    );
  });
});
