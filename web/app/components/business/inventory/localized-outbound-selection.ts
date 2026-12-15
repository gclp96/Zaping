export type OutboundWarehouse = {
  id: string;
  name: string;
};

export type OutboundPosition = {
  id: string;
  productId: string;
  productName: string;
  warehouseId: string;
  storageLocationName: string | null;
  lotNumber: string | null;
  expirationDate: string | null;
  quantity: number;
  revision: number;
  eligible: boolean;
};

export type OutboundSource = {
  positionId: string;
  quantity: number;
  expectedRevision: number;
};

export type OutboundRequirement = {
  productId: string;
  quantity: number;
};

export type OutboundSelection = {
  warehouseId: string;
  allocations: {
    productId: string;
    sources: OutboundSource[];
  }[];
};

export type OutboundCapability = {
  enabled: boolean;
  warehouses: OutboundWarehouse[];
};

export const MAX_OUTBOUND_QUANTITY = 2147483647;

export const DISABLED_OUTBOUND_CAPABILITY:
  OutboundCapability = {
    enabled: false,
    warehouses: [],
  };

export function buildOutboundSelection(
  capability: OutboundCapability | null,
  warehouseId: string,
  positions: readonly OutboundPosition[],
  sources: readonly OutboundSource[],
  requirements?: readonly OutboundRequirement[],
): OutboundSelection | null {
  if (
    capability?.enabled !== true ||
    !warehouseId ||
    !capability.warehouses.some(
      (warehouse) => warehouse.id === warehouseId,
    ) ||
    sources.length === 0 ||
    sources.length > 1000
  ) {
    return null;
  }

  const positionMap = new Map(
    positions.map((position) => [
      position.id,
      position,
    ]),
  );

  if (positionMap.size !== positions.length) {
    return null;
  }

  const selectedIds = new Set<string>();

  const totals = new Map<string, number>();

  const allocations = new Map<
    string,
    OutboundSource[]
  >();

  for (const source of sources) {
    const position = positionMap.get(
      source.positionId,
    );

    if (
      !position ||
      selectedIds.has(source.positionId) ||
      position.warehouseId !== warehouseId ||
      position.eligible !== true ||
      !Number.isInteger(position.quantity) ||
      position.quantity < 0 ||
      position.quantity > MAX_OUTBOUND_QUANTITY ||
      !Number.isInteger(source.quantity) ||
      source.quantity <= 0 ||
      source.quantity > position.quantity ||
      !Number.isInteger(source.expectedRevision) ||
      source.expectedRevision < 0 ||
      source.expectedRevision >=
        MAX_OUTBOUND_QUANTITY ||
      source.expectedRevision !== position.revision
    ) {
      return null;
    }

    selectedIds.add(source.positionId);

    const total =
      (totals.get(position.productId) ?? 0) +
      source.quantity;

    if (total > MAX_OUTBOUND_QUANTITY) {
      return null;
    }

    totals.set(position.productId, total);

    const items =
      allocations.get(position.productId) ?? [];

    items.push({
      positionId: source.positionId,
      quantity: source.quantity,
      expectedRevision: source.expectedRevision,
    });

    allocations.set(position.productId, items);
  }

  if (requirements !== undefined) {
    const ids = new Set(
      requirements.map((item) => item.productId),
    );

    if (
      ids.size !== requirements.length ||
      totals.size !== requirements.length ||
      requirements.some(
        (item) =>
          !Number.isInteger(item.quantity) ||
          item.quantity <= 0 ||
          totals.get(item.productId) !== item.quantity,
      )
    ) {
      return null;
    }
  }

  return {
    warehouseId,
    allocations: [...allocations.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([productId, sources]) => ({
        productId,
        sources: sources.sort((a, b) =>
          a.positionId.localeCompare(b.positionId),
        ),
      })),
  };
}
