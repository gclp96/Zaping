import type { ReceiptDestinationControls } from '../types';

type Props = {
  destination?: ReceiptDestinationControls;
  saving: boolean;
};

export default function ReceiptDestinationFields({
  destination,
  saving,
}: Props) {
  const enabled = destination?.capability.enabled === true;

  const warehouses = enabled
    ? destination.capability.warehouses
    : [];

  const locations =
    warehouses.find(
      (warehouse) => warehouse.id === destination?.warehouseId,
    )?.locations ?? [];

  const selectClass =
    'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100';

  return (
    <section
      aria-label="Destino de recepción"
      className="space-y-3 rounded-lg border border-gray-200 p-4"
    >
      <h3 className="text-sm font-semibold">
        Destino de recepción
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="receipt-warehouse"
            className="mb-1 block text-sm font-medium"
          >
            Almacén
          </label>
          <select
            id="receipt-warehouse"
            className={selectClass}
            value={destination?.warehouseId ?? ''}
            disabled={!enabled || saving}
            onChange={(event) =>
              destination?.onWarehouseChange(event.target.value)
            }
          >
            <option value="">Sin destino asignado</option>
            {warehouses.map((warehouse) => (
              <option key={warehouse.id} value={warehouse.id}>
                {warehouse.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="receipt-storage-location"
            className="mb-1 block text-sm font-medium"
          >
            Ubicación interna (opcional)
          </label>
          <select
            id="receipt-storage-location"
            className={selectClass}
            value={destination?.storageLocationId ?? ''}
            disabled={
              !enabled ||
              saving ||
              !destination?.warehouseId ||
              locations.length === 0
            }
            onChange={(event) =>
              destination?.onStorageLocationChange(
                event.target.value,
              )
            }
          >
            <option value="">Sin ubicación interna</option>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="text-xs text-gray-600">
        {!enabled
          ? 'La recepción por almacén todavía no está habilitada.'
          : 'El destino seleccionado se aplica a toda la recepción.'}
      </p>
    </section>
  );
}
