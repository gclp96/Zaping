'use client';

import { useId } from 'react';

import Button from '@/app/components/ui/Button';
import Input from '@/app/components/ui/Input';

import {
  buildOutboundSelection,
  MAX_OUTBOUND_QUANTITY,
  type OutboundCapability,
  type OutboundPosition,
  type OutboundRequirement,
  type OutboundSource,
} from './localized-outbound-selection';

export type OutboundSelectorValue = {
  warehouseId: string;
  sources: OutboundSource[];
};

type LocalizedOutboundSelectorProps = {
  capability: OutboundCapability | null;
  positions: readonly OutboundPosition[];
  value: OutboundSelectorValue;
  requirements?: readonly OutboundRequirement[];
  loading?: boolean;
  disabled?: boolean;
  onChange: (value: OutboundSelectorValue) => void;
};

export default function LocalizedOutboundSelector({
  capability,
  positions,
  value,
  requirements,
  loading = false,
  disabled = false,
  onChange,
}: LocalizedOutboundSelectorProps) {
  const warehouseInputId = useId();

  if (capability?.enabled !== true) {
    return (
      <div
        role="status"
        className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600"
      >
        Las salidas por almacén y ubicación aún
        no están habilitadas.
      </div>
    );
  }

  const warehouseAuthorized =
    capability.warehouses.some(
      (warehouse) =>
        warehouse.id === value.warehouseId,
    );

  const busy = loading || disabled;

  const requiredProducts = requirements
    ? new Set(
        requirements.map(
          (item) => item.productId,
        ),
      )
    : null;

  const visiblePositions = warehouseAuthorized
    ? positions.filter(
        (position) =>
          position.warehouseId ===
            value.warehouseId &&
          (
            !requiredProducts ||
            requiredProducts.has(
              position.productId,
            )
          ),
      )
    : [];

  const duplicatePositions =
    new Set(
      visiblePositions.map(
        (position) => position.id,
      ),
    ).size !== visiblePositions.length;

  const selection =
    !loading && !duplicatePositions
      ? buildOutboundSelection(
          capability,
          value.warehouseId,
          visiblePositions,
          value.sources,
          requirements,
        )
      : null;

  const sourcesById = new Map(
    value.sources.map((source) => [
      source.positionId,
      source,
    ]),
  );

  const selectedTotal = value.sources.reduce(
    (total, source) =>
      total + source.quantity,
    0,
  );

  const requiredTotal = requirements?.reduce(
    (total, item) =>
      total + item.quantity,
    0,
  );

  function changeWarehouse(
    warehouseId: string,
  ) {
    if (
      busy ||
      (
        warehouseId !== '' &&
        !capability?.warehouses.some(
          (warehouse) =>
            warehouse.id === warehouseId,
        )
      )
    ) {
      return;
    }

    if (warehouseId === value.warehouseId) {
      return;
    }

    // Explicit warehouse changes clear
    // the previous allocation.
    onChange({
      warehouseId,
      sources: [],
    });
  }

  function changeQuantity(
    position: OutboundPosition,
    raw: string,
  ) {
    if (
      busy ||
      !warehouseAuthorized ||
      position.eligible !== true ||
      duplicatePositions ||
      position.warehouseId !==
        value.warehouseId
    ) {
      return;
    }

    const previous =
      sourcesById.get(position.id);

    const quantity =
      raw === '' ? 0 : Number(raw);

    if (!Number.isFinite(quantity)) {
      return;
    }

    const remaining = value.sources.filter(
      (source) =>
        source.positionId !== position.id,
    );

    if (quantity === 0) {
      onChange({
        ...value,
        sources: remaining,
      });

      return;
    }

    onChange({
      ...value,
      sources: [
        ...remaining,
        {
          positionId: position.id,
          quantity,

          // Never refresh a selected revision
          // silently when stock data changes.
          expectedRevision:
            previous?.expectedRevision ??
            position.revision,
        },
      ],
    });
  }

  function clearSelection() {
    if (busy) return;

    onChange({
      ...value,
      sources: [],
    });
  }

  return (
    <section
      aria-label="Selección de existencias"
      className="space-y-4 rounded-xl border border-gray-200 bg-white p-4"
    >
      <div>
        <h3 className="font-semibold text-gray-900">
          Seleccionar existencias
        </h3>

        <p className="mt-1 text-sm text-gray-500">
          Distribuye la salida entre posiciones
          del mismo almacén.
        </p>
      </div>

      <div>
        <label
          htmlFor={warehouseInputId}
          className="mb-2 block font-medium text-gray-700"
        >
          Almacén de origen
        </label>

        <select
          id={warehouseInputId}
          value={value.warehouseId}
          disabled={busy}
          onChange={(event) =>
            changeWarehouse(
              event.target.value,
            )
          }
          className="w-full rounded-lg border border-gray-300 bg-white p-3 disabled:bg-gray-100"
        >
          <option value="">
            Seleccionar almacén
          </option>

          {value.warehouseId &&
            !warehouseAuthorized && (
              <option
                value={value.warehouseId}
                disabled
              >
                Almacén no autorizado
              </option>
            )}

          {capability.warehouses.map(
            (warehouse) => (
              <option
                key={warehouse.id}
                value={warehouse.id}
              >
                {warehouse.name}
              </option>
            ),
          )}
        </select>
      </div>

      {value.warehouseId &&
        !warehouseAuthorized && (
          <p
            role="alert"
            className="text-sm text-red-600"
          >
            El almacén seleccionado ya no está
            autorizado. Selecciona otro almacén.
          </p>
        )}

      {loading ? (
        <p
          role="status"
          className="text-sm text-gray-500"
        >
          Cargando existencias...
        </p>
      ) : duplicatePositions ? (
        <p
          role="alert"
          className="text-sm text-red-600"
        >
          Las existencias recibidas contienen
          posiciones duplicadas.
        </p>
      ) : warehouseAuthorized ? (
        visiblePositions.length === 0 ? (
          <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-500">
            No hay posiciones disponibles
            para esta selección.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b bg-gray-50 text-gray-600">
                <tr>
                  <th className="p-3">
                    Producto
                  </th>
                  <th className="p-3">
                    Ubicación
                  </th>
                  <th className="p-3">
                    Lote / Caducidad
                  </th>
                  <th className="p-3 text-right">
                    Disponible
                  </th>
                  <th className="p-3">
                    Salida
                  </th>
                </tr>
              </thead>

              <tbody>
                {visiblePositions.map(
                  (position) => {
                    const source =
                      sourcesById.get(
                        position.id,
                      );

                    const validAvailability =
                      Number.isInteger(
                        position.quantity,
                      ) &&
                      position.quantity >= 0 &&
                      position.quantity <=
                        MAX_OUTBOUND_QUANTITY;

                    const validRevision =
                      Number.isInteger(
                        position.revision,
                      ) &&
                      position.revision >= 0 &&
                      position.revision <
                        MAX_OUTBOUND_QUANTITY;

                    const stale =
                      source !== undefined &&
                      source.expectedRevision !==
                        position.revision;

                    const invalid =
                      source !== undefined &&
                      (
                        !Number.isInteger(
                          source.quantity,
                        ) ||
                        source.quantity <= 0 ||
                        source.quantity >
                          position.quantity
                      );

                    return (
                      <tr
                        key={position.id}
                        className="border-b border-gray-100"
                      >
                        <td className="p-3 font-medium text-gray-900">
                          {position.productName}
                        </td>

                        <td className="p-3">
                          {position.storageLocationName ??
                            'Sin ubicación específica'}
                        </td>

                        <td className="p-3">
                          <div>
                            {position.lotNumber ??
                              'Sin lote'}
                          </div>

                          <div className="mt-1 text-xs text-gray-500">
                            {position.expirationDate ??
                              'Sin caducidad'}
                          </div>
                        </td>

                        <td className="p-3 text-right font-medium tabular-nums">
                          {validAvailability
                            ? position.quantity
                            : '—'}
                        </td>

                        <td className="min-w-32 p-3">
                          <Input
                            type="number"
                            min={0}
                            max={position.quantity}
                            step={1}
                            value={
                              source?.quantity ??
                              ''
                            }
                            placeholder="0"
                            aria-label={
                              `Salida de ${position.productName}, ` +
                              `${position.storageLocationName ?? 'sin ubicación'}, ` +
                              `${position.lotNumber ?? 'sin lote'}, ` +
                              `posición ${position.id}`
                            }
                            disabled={
                              busy ||
                              position.eligible !== true ||
                              !validAvailability ||
                              !validRevision ||
                              position.quantity === 0 ||
                              stale
                            }
                            error={
                              stale
                                ? 'Existencia modificada. Limpia y vuelve a seleccionar.'
                                : invalid
                                  ? 'Cantidad inválida.'
                                  : undefined
                            }
                            onChange={(event) =>
                              changeQuantity(
                                position,
                                event.target.value,
                              )
                            }
                          />

                          {position.eligible !== true && (
                            <p className="mt-1 text-xs text-gray-500">
                              No disponible para salida
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  },
                )}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      <div className="space-y-2 rounded-lg bg-gray-50 p-3">
        {requirements?.map(
          (requirement) => {
            const assigned =
              value.sources.reduce(
                (total, source) => {
                  const position =
                    visiblePositions.find(
                      (item) =>
                        item.id ===
                          source.positionId,
                    );

                  return position?.productId ===
                    requirement.productId
                    ? total + source.quantity
                    : total;
                },
                0,
              );

            const productName =
              visiblePositions.find(
                (position) =>
                  position.productId ===
                    requirement.productId,
              )?.productName ??
              requirement.productId;

            return (
              <div
                key={requirement.productId}
                className="flex justify-between gap-3 text-sm"
              >
                <span>{productName}</span>

                <span
                  className={
                    assigned ===
                      requirement.quantity
                      ? 'font-medium text-green-700'
                      : 'font-medium text-amber-700'
                  }
                >
                  {assigned} / {requirement.quantity}
                </span>
              </div>
            );
          },
        )}

        <div className="flex justify-between gap-3">
          <span className="text-sm text-gray-600">
            Total seleccionado
          </span>

          <strong className="tabular-nums text-gray-900">
            {selectedTotal}
            {requiredTotal !== undefined
              ? ` / ${requiredTotal}`
              : ''}
          </strong>
        </div>

        {value.sources.length > 0 && (
          <p
            role="status"
            className={
              selection
                ? 'text-sm text-green-700'
                : 'text-sm text-amber-700'
            }
          >
            {selection
              ? 'Asignación completa y válida.'
              : 'Revisa las cantidades, posiciones y revisiones seleccionadas.'}
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={
            busy ||
            value.sources.length === 0
          }
          onClick={clearSelection}
        >
          Limpiar selección
        </Button>
      </div>
    </section>
  );
}
