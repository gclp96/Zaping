import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PhysicalResult, requirePhysical } from './physical-inventory.contract';
import { requireTransaction } from './inventory-compatibility-projection.service';

export type ReceiptHistoryItem = {
  id: string;
  productId: string;
  batchId: string | null;
  quantityReceived: number;
  unitCost: number;
};

@Injectable()
export class InventoryCompatibilityHistoryService {
  // Candidate C only: exact physical allocations remain in EffectLines.
  async writeSale(
    tx: Prisma.TransactionClient,
    result: PhysicalResult,
    items: {
      id: string;
      productId: string;
      quantity: number;
      unitCost: number;
    }[],
    notes: string,
  ) {
    requireTransaction(tx);
    if (result.replay) return;
    const effect = result.effect;
    requirePhysical(
      effect.kind === 'DEFINITIVE_OUT' &&
        effect.originType === 'SALE' &&
        effect.originOperation === 'CONFIRM',
      'SALE_PHYSICAL_EFFECT_MISMATCH',
    );
    const facts = await tx.inventoryPhysicalEffectLine.findMany({
      where: { effectId: effect.id, companyId: effect.companyId },
      include: { position: true },
    });
    requirePhysical(
      facts.length === effect.lineCount && facts.length > 0,
      'SALE_PHYSICAL_EFFECT_MISMATCH',
    );
    const totals = new Map<string, number>();
    for (const f of facts) {
      requirePhysical(
        f.delta < 0 &&
          f.position.companyId === effect.companyId &&
          f.position.state === 'AVAILABLE' &&
          f.position.inventoryBatchId === null,
        'SALE_PHYSICAL_EFFECT_MISMATCH',
      );
      totals.set(
        f.position.productId,
        (totals.get(f.position.productId) ?? 0) - f.delta,
      );
    }
    requirePhysical(
      new Set(items.map((i) => i.productId)).size === items.length &&
        totals.size === items.length &&
        items.every(
          (i) =>
            Number.isInteger(i.quantity) &&
            i.quantity > 0 &&
            totals.get(i.productId) === i.quantity,
        ),
      'SALE_PHYSICAL_EFFECT_MISMATCH',
    );
    const products = await tx.product.findMany({
      where: {
        companyId: effect.companyId,
        id: { in: items.map((i) => i.productId) },
      },
    });
    requirePhysical(
      products.length === items.length,
      'SALE_PHYSICAL_EFFECT_MISMATCH',
    );
    for (const item of [...items].sort((a, b) =>
      a.productId < b.productId ? -1 : 1,
    )) {
      await tx.inventoryMovement.create({
        data: {
          companyId: effect.companyId,
          productId: item.productId,
          batchId: null,
          movementType: 'OUT',
          quantity: item.quantity,
          balance: products.find((p) => p.id === item.productId)!.stock,
          unitCost: item.unitCost,
          referenceType: 'SALE',
          referenceId: effect.originId,
          createdBy: effect.actorId,
          notes,
        },
      });
    }
  }

  async writeLocalizedSale(
    tx: Prisma.TransactionClient,
    result: PhysicalResult,
    items: {
      productId: string;
      quantity: number;
    }[],
    notes: string,
  ) {
    requireTransaction(tx);

    const mismatch = 'SALE_PHYSICAL_EFFECT_MISMATCH' as const;
    const effect = result.effect;

    requirePhysical(
      !result.replay &&
        effect.kind === 'DEFINITIVE_OUT' &&
        effect.originType === 'SALE' &&
        effect.originOperation === 'CONFIRM',
      mismatch,
    );

    const facts = await tx.inventoryPhysicalEffectLine.findMany({
      where: {
        companyId: effect.companyId,
        effectId: effect.id,
      },
      include: { position: true },
      orderBy: { sequence: 'asc' },
    });

    requirePhysical(
      facts.length > 0 && facts.length === effect.lineCount,
      mismatch,
    );

    const warehouseId = facts[0].position.warehouseId;
    requirePhysical(warehouseId, mismatch);

    const totals = new Map<string, number>();

    const groups = new Map<
      string,
      {
        productId: string;
        batchId: string | null;
        quantity: number;
      }
    >();

    for (const [index, fact] of facts.entries()) {
      const position = fact.position;

      requirePhysical(
        fact.companyId === effect.companyId &&
          fact.effectId === effect.id &&
          fact.positionId === position.id &&
          position.companyId === effect.companyId &&
          position.state === 'AVAILABLE' &&
          position.warehouseId === warehouseId &&
          position.contextType === null &&
          position.contextId === null &&
          fact.sequence === index + 1 &&
          Number.isInteger(fact.delta) &&
          fact.delta < 0 &&
          fact.quantityAfter === fact.quantityBefore + fact.delta &&
          fact.quantityAfter >= 0 &&
          fact.revisionAfter === fact.revisionBefore + 1,
        mismatch,
      );

      const quantity = -fact.delta;

      totals.set(
        position.productId,
        (totals.get(position.productId) ?? 0) + quantity,
      );

      const key = JSON.stringify([
        position.productId,
        position.inventoryBatchId,
      ]);

      const previous = groups.get(key);

      groups.set(key, {
        productId: position.productId,
        batchId: position.inventoryBatchId,
        quantity: (previous?.quantity ?? 0) + quantity,
      });
    }

    requirePhysical(
      items.length > 0 &&
        new Set(items.map((item) => item.productId)).size === items.length &&
        totals.size === items.length &&
        items.every(
          (item) =>
            Number.isInteger(item.quantity) &&
            item.quantity > 0 &&
            totals.get(item.productId) === item.quantity,
        ),
      mismatch,
    );

    // Product locks are retained by the physical writer.
    // Read post-projection stock and the existing sale cost basis.
    const products = await tx.product.findMany({
      where: {
        companyId: effect.companyId,
        id: { in: [...totals.keys()] },
      },
      select: {
        id: true,
        stock: true,
        cost: true,
      },
    });

    requirePhysical(products.length === totals.size, mismatch);

    const byId = new Map(products.map((product) => [product.id, product]));

    const balances = new Map(
      products.map((product) => [
        product.id,
        product.stock + totals.get(product.id)!,
      ]),
    );

    const rows = [...groups.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    for (const [, row] of rows) {
      const product = byId.get(row.productId);
      const before = balances.get(row.productId);

      requirePhysical(product && before !== undefined, mismatch);

      const balance = before - row.quantity;
      requirePhysical(balance >= 0, mismatch);

      await tx.inventoryMovement.create({
        data: {
          companyId: effect.companyId,
          productId: row.productId,
          batchId: row.batchId,
          movementType: 'OUT',
          quantity: row.quantity,
          balance,
          unitCost: product.cost,
          referenceType: 'SALE',
          referenceId: effect.originId,
          createdBy: effect.actorId,
          notes,
        },
      });

      balances.set(row.productId, balance);
    }

    requirePhysical(
      products.every((product) => balances.get(product.id) === product.stock),
      mismatch,
    );
  }

  async write(
    tx: Prisma.TransactionClient,
    result: PhysicalResult,
    receiptItems?: ReceiptHistoryItem[],
  ) {
    requireTransaction(tx);
    if (result.replay) return;
    const effect = result.effect;
    const facts = await tx.inventoryPhysicalEffectLine.findMany({
      where: { effectId: effect.id, companyId: effect.companyId },
      include: { position: true },
      orderBy: { sequence: 'asc' },
    });
    const deltas = new Map<string, number>();
    for (const f of facts)
      deltas.set(
        f.position.productId,
        (deltas.get(f.position.productId) ?? 0) + f.delta,
      );
    const products = await tx.product.findMany({
      where: { companyId: effect.companyId, id: { in: [...deltas.keys()] } },
    });
    requirePhysical(products.length === deltas.size);
    const balances = new Map(
      products.map((p) => [p.id, p.stock - deltas.get(p.id)!]),
    );
    const rows = receiptItems
      ? [...receiptItems]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((i) => ({
            productId: i.productId,
            batchId: i.batchId,
            delta: i.quantityReceived,
            unitCost: i.unitCost,
            positionId: null,
          }))
      : facts.map((f) => ({
          productId: f.position.productId,
          batchId: f.position.inventoryBatchId,
          delta: f.delta,
          unitCost: undefined,
          positionId: f.positionId,
        }));
    const actual = new Map<string, number>();
    for (const row of rows)
      actual.set(row.productId, (actual.get(row.productId) ?? 0) + row.delta);
    requirePhysical(
      actual.size === deltas.size &&
        [...deltas].every(([id, q]) => actual.get(id) === q),
    );
    for (const row of rows) {
      const balance = balances.get(row.productId)! + row.delta;
      balances.set(row.productId, balance);
      const count = effect.kind === 'COUNT_CORRECTION';
      await tx.inventoryMovement.create({
        data: {
          companyId: effect.companyId,
          productId: row.productId,
          batchId: row.batchId,
          movementType: count ? 'ADJUSTMENT' : row.delta > 0 ? 'IN' : 'OUT',
          quantity: count ? balance : Math.abs(row.delta),
          balance,
          referenceType: receiptItems
            ? 'PURCHASE_RECEIPT'
            : 'INVENTORY_MANUAL_PHYSICAL_MUTATION',
          referenceId: receiptItems ? effect.originId : effect.id,
          createdBy: effect.actorId,
          unitCost: row.unitCost,
          notes: count
            ? `COUNT_CORRECTION position=${row.positionId}; ${effect.reason}`
            : effect.reason,
        },
      });
    }
  }
}
