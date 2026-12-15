import { Injectable } from '@nestjs/common';
import {
  LocalizedOutboundContext,
  LocalizedOutboundInput,
  prepareLocalizedOutbound,
  assertLocalizedOutboundSources,
} from './localized-outbound-evidence';
import {
  InventoryBatch,
  InventoryPosition,
  Prisma,
  Product,
} from '@prisma/client';
import {
  Credit,
  CountCorrection,
  Debit,
  Transfer,
  PhysicalCommand,
  PhysicalRequest,
  PhysicalResult,
  PositionKey,
  MAX_PHYSICAL_QUANTITY,
  normalizePhysicalRequest,
  physicalRequestHash,
  physicalTargets,
  positionIdentity,
  isLegacyPosition,
  requirePhysical,
  physicalPersistenceError,
} from './physical-inventory.contract';
import { PhysicalInventoryRepository } from './physical-inventory.repository';
import {
  authorizePurchaseReceiptCredit,
  requireLocalizedReceiptCredit,
  PurchaseReceiptCreditContext,
  PurchaseReceiptCreditInput,
} from './purchase-receipt-credit.authorization';
import {
  physicalExpirationEligibility,
  storedExpirationDay,
} from './physical-expiration-policy';
import {
  DispatchCorrectionMaterialInput,
  CorrectionContext,
  loadCorrectionContext,
  correctionTransaction,
  correctionOrigin,
  assertCorrectionWriterBoundary,
  correctionTransferRequest,
  assertCorrectionSources,
  classifyCorrectionEvidence,
} from './dispatch-correction-physical.adapter';

type PlannedLine = {
  key: PositionKey;
  position?: InventoryPosition;
  delta: number;
  expectedRevision?: number;
};
const sortedUnique = (ids: string[]) => [...new Set(ids)].sort();
function positionKey(position: InventoryPosition): PositionKey {
  return {
    productId: position.productId,
    inventoryBatchId: position.inventoryBatchId,
    state: position.state,
    contextType: position.contextType,
    contextId: position.contextId,
    warehouseId: position.warehouseId,
    storageLocationId: position.storageLocationId,
    ...(position.expirationDate
      ? { expirationDate: position.expirationDate.toISOString().slice(0, 10) }
      : {}),
  } as PositionKey;
}

@Injectable()
export class PhysicalInventoryService {
  constructor(private readonly repository: PhysicalInventoryRepository) {}

  async debitLocalizedOutbound(
    tx: Prisma.TransactionClient,
    input: LocalizedOutboundInput,
  ): Promise<PhysicalResult> {
    try {
      const outbound = await prepareLocalizedOutbound(tx, input);

      return await this.mutate(
        tx,
        outbound.request,
        undefined,
        undefined,
        outbound,
      );
    } catch (error) {
      throw physicalPersistenceError(error);
    }
  }

  async creditPurchaseReceipt(
    tx: Prisma.TransactionClient,
    input: PurchaseReceiptCreditInput,
  ): Promise<PhysicalResult> {
    try {
      const receipt = await authorizePurchaseReceiptCredit(tx, input);
      return await this.mutate(tx, receipt.request, undefined, receipt);
    } catch (error) {
      throw physicalPersistenceError(error);
    }
  }

  async classifyCommittedDispatchCorrectionMaterial(
    tx: Prisma.TransactionClient,
    input: DispatchCorrectionMaterialInput,
    mixedDispatch = false,
  ): Promise<PhysicalResult | null> {
    correctionTransaction(tx);
    let c = await loadCorrectionContext(tx, input, mixedDispatch);
    const lookup: PhysicalRequest = {
      companyId: input.companyId,
      actorId: input.requesterId,
      origin: correctionOrigin(input.correctionId),
      operation: { kind: 'TRANSFER', transfers: [] },
    };
    const effect = await this.repository.findEffect(tx, lookup);
    if (!c && effect) c = await loadCorrectionContext(tx, input, mixedDispatch);
    if (!c) {
      requirePhysical(!effect, 'PHYSICAL_EFFECT_MISMATCH');
      return null;
    }
    return classifyCorrectionEvidence(tx, c, effect);
  }

  async transferDispatchCorrectionMaterial(
    tx: Prisma.TransactionClient,
    input: DispatchCorrectionMaterialInput,
    mixedDispatch = false,
  ): Promise<PhysicalResult> {
    correctionTransaction(tx);
    const replay = await this.classifyCommittedDispatchCorrectionMaterial(
      tx,
      input,
      mixedDispatch,
    );
    if (replay) return replay;
    const c = await loadCorrectionContext(tx, input, mixedDispatch);
    requirePhysical(c, 'PHYSICAL_EFFECT_MISMATCH');
    await assertCorrectionWriterBoundary(tx, c);
    const request = await correctionTransferRequest(tx, c);
    return this.mutate(tx, request, c);
  }

  countCorrection(
    tx: Prisma.TransactionClient,
    command: PhysicalCommand,
    count: CountCorrection,
  ) {
    return this.apply(tx, {
      ...command,
      operation: { kind: 'COUNT_CORRECTION', ...count },
    });
  }

  creditAvailable(
    tx: Prisma.TransactionClient,
    command: PhysicalCommand,
    credits: Credit[],
  ) {
    return this.apply(tx, {
      ...command,
      operation: { kind: 'CREDIT', credits },
    });
  }
  transfer(
    tx: Prisma.TransactionClient,
    command: PhysicalCommand,
    transfers: Transfer[],
  ) {
    return this.apply(tx, {
      ...command,
      operation: { kind: 'TRANSFER', transfers },
    });
  }
  definitiveOut(
    tx: Prisma.TransactionClient,
    command: PhysicalCommand,
    debits: Debit[],
  ) {
    return this.apply(tx, {
      ...command,
      operation: { kind: 'DEFINITIVE_OUT', debits },
    });
  }

  // Caller MUST let any error escape its transaction callback. No partial commit.
  async apply(
    tx: Prisma.TransactionClient,
    input: PhysicalRequest,
  ): Promise<PhysicalResult> {
    try {
      // PrismaClient is structurally assignable to TransactionClient in TS.
      // Reject that accidental non-transactional call before any database access.
      requirePhysical(tx && typeof tx === 'object' && !('$transaction' in tx));
      requirePhysical(
        input.origin?.type !== 'PURCHASE_RECEIPT',
        'PHYSICAL_EFFECT_MISMATCH',
      );
      return await this.mutate(tx, normalizePhysicalRequest(input));
    } catch (error) {
      throw physicalPersistenceError(error);
    }
  }

  // Outer orchestration supplies a FRESH valid client only after the loser has
  // fully rolled back. This class never starts/retries a transaction.
  async classifyCommittedEffect(
    tx: Prisma.TransactionClient,
    input: PhysicalRequest,
  ): Promise<PhysicalResult | null> {
    try {
      const request = normalizePhysicalRequest(input);
      requirePhysical(
        physicalTargets(request.operation).every(isLegacyPosition),
      );
      const effect = await this.repository.findEffect(tx, request);
      if (!effect) return null;
      requirePhysical(
        effect.requestHash === physicalRequestHash(request),
        'PHYSICAL_EFFECT_MISMATCH',
      );
      return { replay: true, effect, projectionDeltas: [] };
    } catch (error) {
      throw physicalPersistenceError(error);
    }
  }

  private async mutate(
    tx: Prisma.TransactionClient,
    request: PhysicalRequest,
    correction?: CorrectionContext,
    receipt?: PurchaseReceiptCreditContext,
    outbound?: LocalizedOutboundContext,
  ): Promise<PhysicalResult> {
    const op = request.operation;

    if (outbound) {
      requirePhysical(
        !receipt &&
          !correction &&
          request === outbound.request &&
          op.kind === 'DEFINITIVE_OUT',
        'PHYSICAL_EFFECT_MISMATCH',
      );
    }
    const targets = physicalTargets(op);
    const localizedReceipt = targets.every(isLegacyPosition)
      ? undefined
      : receipt;

    requirePhysical(targets.every(isLegacyPosition) || localizedReceipt);

    if (localizedReceipt) {
      requirePhysical(
        request === localizedReceipt.request &&
          request.origin.type === 'PURCHASE_RECEIPT' &&
          request.origin.operation === 'RECEIVE_QUANTITY' &&
          op.kind === 'CREDIT',
        'PHYSICAL_EFFECT_MISMATCH',
      );

      for (const credit of op.credits) {
        requireLocalizedReceiptCredit(
          tx,
          localizedReceipt,
          request.companyId,
          credit.target,
          credit.quantity,
        );
      }
    }

    const classify = () =>
      correction
        ? this.repository
            .findEffect(tx, request)
            .then((effect) =>
              classifyCorrectionEvidence(tx, correction, effect),
            )
        : localizedReceipt
          ? this.classifyLocalizedReceiptEffect(tx, localizedReceipt)
          : outbound
            ? this.repository.findEffect(tx, request).then((effect) => {
                requirePhysical(!effect, 'PHYSICAL_EFFECT_CLAIM_CONFLICT');
                return null;
              })
            : this.classifyCommittedEffect(tx, request);
    const early = await classify();
    if (early) return early;
    const debits =
      op.kind === 'CREDIT' || op.kind === 'COUNT_CORRECTION'
        ? []
        : op.kind === 'TRANSFER'
          ? op.transfers
          : op.debits;
    const sourceIds =
      op.kind === 'COUNT_CORRECTION'
        ? [op.sourceId]
        : sortedUnique(debits.map((d) => d.sourceId));
    const discovered = await this.repository.findSources(
      tx,
      request.companyId,
      sourceIds,
    );
    requirePhysical(
      discovered.length === sourceIds.length,
      'PHYSICAL_POSITION_NOT_FOUND',
    );
    if (outbound) {
      assertLocalizedOutboundSources(tx, outbound, discovered);
    }

    if (correction)
      await assertCorrectionSources(tx, correction, request, discovered);
    const productIds = sortedUnique([
      ...discovered.map((p) => p.productId),
      ...targets.map((p) => p.productId),
    ]);
    const products = await this.repository.lockProducts(
      tx,
      request.companyId,
      productIds,
    );
    requirePhysical(products.length === productIds.length, 'PRODUCT_NOT_FOUND');
    const lockedReplay = await classify();
    if (lockedReplay) return lockedReplay;
    const batchIds = sortedUnique(
      [
        ...discovered.map((p) => p.inventoryBatchId),
        ...targets.map((p) => p.inventoryBatchId),
      ].filter((id): id is string => id !== null),
    );
    const batches = await this.repository.lockBatches(
      tx,
      request.companyId,
      batchIds,
    );
    requirePhysical(
      batches.length === batchIds.length,
      'INVENTORY_BATCH_NOT_FOUND',
    );
    const positions = await this.repository.lockPositions(
      tx,
      request.companyId,
      sourceIds,
      targets,
    );
    const targetIdentities = new Set(targets.map(positionIdentity));

    requirePhysical(
      localizedReceipt
        ? sourceIds.length === 0 &&
            positions.every(
              (position) =>
                position.companyId === request.companyId &&
                targetIdentities.has(positionIdentity(positionKey(position))),
            )
        : outbound
          ? targets.length === 0 &&
            positions.length === sourceIds.length &&
            positions.every(
              (position) =>
                position.companyId === request.companyId &&
                position.state === 'AVAILABLE' &&
                position.warehouseId === outbound.warehouseId &&
                position.contextType === null &&
                position.contextId === null &&
                sourceIds.includes(position.id),
            )
          : positions.every(isLegacyPosition),
      'PHYSICAL_SOURCE_NOT_ELIGIBLE',
    );

    if (outbound) {
      assertLocalizedOutboundSources(tx, outbound, positions);
    }
    if (correction)
      await assertCorrectionSources(tx, correction, request, positions);
    const byId = new Map(positions.map((p) => [p.id, p]));
    requirePhysical(
      sourceIds.every((id) => byId.has(id)),
      'PHYSICAL_POSITION_NOT_FOUND',
    );
    const byKey = new Map(
      positions.map((p) => [positionIdentity(positionKey(p)), p]),
    );
    const productMap = new Map(products.map((p) => [p.id, p]));
    const batchMap = new Map(batches.map((b) => [b.id, b]));
    // Read configuration only after Product -> Batch -> Position locks. This is
    // a plain tenant-scoped read: no new Company lock or lock-order change.
    const hasKnownExpiry =
      targets.some((key) => key.expirationDate != null) ||
      positions.some((p) => p.expirationDate != null) ||
      batches.some((batch) => batch.expirationDate != null);
    const company = hasKnownExpiry
      ? await tx.company.findUnique({
          where: { id: request.companyId },
          select: { timezone: true },
        })
      : null;
    if (hasKnownExpiry) requirePhysical(company, 'INVENTORY_TENANT_MISMATCH');
    const asOf = new Date();
    const assertNotExpired = (day: string | null) => {
      if (day === null) return;
      requirePhysical(company, 'INVENTORY_TENANT_MISMATCH');
      requirePhysical(
        physicalExpirationEligibility(day, company.timezone, asOf) !==
          'EXPIRED',
        'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      );
    };
    const plan = new Map<string, PlannedLine>();
    const add = (
      key: PositionKey,
      delta: number,
      expectedRevision?: number,
    ) => {
      const product = productMap.get(key.productId);
      requirePhysical(product, 'PRODUCT_NOT_FOUND');
      this.validateKey(
        key,
        product,
        batchMap,
        assertNotExpired,
        receipt,
        outbound,
      );
      const identity = positionIdentity(key);
      const existing = plan.get(identity);
      requirePhysical(
        !existing || Math.sign(existing.delta) === Math.sign(delta),
      );
      requirePhysical(
        !existing ||
          existing.expectedRevision === undefined ||
          expectedRevision === undefined ||
          existing.expectedRevision === expectedRevision,
      );
      plan.set(identity, {
        key,
        position: byKey.get(identity),
        delta: (existing?.delta ?? 0) + delta,
        expectedRevision: existing?.expectedRevision ?? expectedRevision,
      });
    };
    if (op.kind === 'COUNT_CORRECTION') {
      const source = byId.get(op.sourceId)!;
      requirePhysical(
        source.state === 'AVAILABLE',
        'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      );
      add(
        positionKey(source),
        op.countedQuantity - source.quantity,
        op.expectedRevision,
      );
    } else if (op.kind === 'CREDIT') {
      for (const credit of op.credits) add(credit.target, credit.quantity);
    } else {
      for (const debit of debits) {
        const source = byId.get(debit.sourceId)!;
        add(positionKey(source), -debit.quantity, debit.expectedSourceRevision);
      }
      if (op.kind === 'TRANSFER') {
        for (const transfer of op.transfers) {
          const source = byId.get(transfer.sourceId)!;
          requirePhysical(
            source.productId === transfer.target.productId &&
              source.inventoryBatchId === transfer.target.inventoryBatchId &&
              (positionKey(source).expirationDate ?? null) ===
                (transfer.target.expirationDate ?? null),
            'INVENTORY_BATCH_PRODUCT_MISMATCH',
          );
          add(transfer.target, transfer.quantity);
        }
      }
    }
    const lines = [...plan.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, v]) => v);
    const deltas = new Map<string, number>();
    for (const line of lines) {
      const quantityBefore = line.position?.quantity ?? 0;
      requirePhysical(
        line.delta >= 0 || line.position,
        'PHYSICAL_POSITION_NOT_FOUND',
      );
      requirePhysical(
        line.expectedRevision === undefined ||
          line.expectedRevision === line.position?.revision,
        'STALE_INVENTORY_REVISION',
      );
      requirePhysical(
        quantityBefore + line.delta >= 0,
        'INSUFFICIENT_PHYSICAL_AVAILABILITY',
      );
      requirePhysical(
        Math.abs(line.delta) <= MAX_PHYSICAL_QUANTITY &&
          quantityBefore + line.delta <= MAX_PHYSICAL_QUANTITY &&
          (line.delta === 0 ||
            (line.position?.revision ?? 0) < MAX_PHYSICAL_QUANTITY),
        'PHYSICAL_QUANTITY_LIMIT',
      );
      deltas.set(
        line.key.productId,
        (deltas.get(line.key.productId) ?? 0) + line.delta,
      );
    }
    const owned = await tx.inventoryPosition.groupBy({
      by: ['productId'],
      where: { companyId: request.companyId, productId: { in: productIds } },
      _sum: { quantity: true },
    });
    for (const productId of productIds) {
      const total =
        (owned.find((p) => p.productId === productId)?._sum.quantity ?? 0) +
        (deltas.get(productId) ?? 0);
      requirePhysical(
        total >= 0 && total <= MAX_PHYSICAL_QUANTITY,
        'PHYSICAL_QUANTITY_LIMIT',
      );
    }
    const actor = await tx.user.findFirst({
      where: { id: request.actorId, companyId: request.companyId },
      select: { id: true },
    });
    requirePhysical(actor, 'INVENTORY_TENANT_MISMATCH');
    const replay = await classify();
    if (replay) return replay;
    const header = correction
      ? await this.repository.claimDispatchCorrectionEffect(
          tx,
          correction.root,
          lines.length,
        )
      : await this.repository.claimEffect(
          tx,
          request,
          outbound?.requestHash ?? physicalRequestHash(request),
          lines.length,
        );
    const staged: Prisma.InventoryPhysicalEffectLineCreateManyInput[] = [];
    for (const [index, line] of lines.entries()) {
      if (outbound) {
        requirePhysical(
          line.position && line.delta < 0,
          'PHYSICAL_SOURCE_NOT_ELIGIBLE',
        );
      }

      const position =
        line.position ??
        (localizedReceipt
          ? await this.repository.createLocalizedReceiptPosition(
              tx,
              request.companyId,
              line.key,
              localizedReceipt,
            )
          : await this.repository.createPosition(
              tx,
              request.companyId,
              line.key,
            ));
      const result = outbound
        ? await this.repository.mutateLocalizedOutboundPosition(
            tx,
            position,
            line.delta,
            outbound,
          )
        : localizedReceipt
          ? await this.repository.mutateLocalizedReceiptPosition(
              tx,
              position,
              line.delta,
              localizedReceipt,
            )
          : line.delta === 0
            ? { count: 1 }
            : await this.repository.mutatePosition(tx, position, line.delta);
      requirePhysical(result.count === 1, 'PHYSICAL_POSITION_CONFLICT');
      staged.push({
        companyId: request.companyId,
        effectId: header.id,
        positionId: position.id,
        sequence: index + 1,
        delta: line.delta,
        quantityBefore: position.quantity,
        quantityAfter: position.quantity + line.delta,
        revisionBefore: position.revision,
        revisionAfter: position.revision + (line.delta === 0 ? 0 : 1),
      });
    }
    const evidence = await this.repository.appendLines(tx, staged);
    return {
      replay: false,
      effect: { ...header, lines: evidence },
      projectionDeltas: productIds.map((productId) => ({
        productId,
        ownedDelta: deltas.get(productId) ?? 0,
      })),
    };
  }

  private async classifyLocalizedReceiptEffect(
    tx: Prisma.TransactionClient,
    context: PurchaseReceiptCreditContext,
  ): Promise<PhysicalResult | null> {
    const request = context.request;

    requirePhysical(
      request.origin.type === 'PURCHASE_RECEIPT' &&
        request.origin.operation === 'RECEIVE_QUANTITY' &&
        request.operation.kind === 'CREDIT',
      'PHYSICAL_EFFECT_MISMATCH',
    );

    for (const credit of request.operation.credits) {
      requireLocalizedReceiptCredit(
        tx,
        context,
        request.companyId,
        credit.target,
        credit.quantity,
      );
    }

    const effect = await this.repository.findEffect(tx, request);

    if (!effect) return null;

    requirePhysical(
      effect.requestHash === physicalRequestHash(request),
      'PHYSICAL_EFFECT_MISMATCH',
    );

    return { replay: true, effect, projectionDeltas: [] };
  }

  private validateKey(
    key: PositionKey,
    product: Product,
    batches: Map<string, InventoryBatch>,
    assertNotExpired: (day: string | null) => void,
    receipt?: PurchaseReceiptCreditContext,
    outbound?: LocalizedOutboundContext,
  ) {
    assertNotExpired(key.expirationDate ?? null);
    // Dated stock is available only through specialized receipt
    // and localized outbound contracts. Generic writers retain the gate.
    requirePhysical(
      key.expirationDate == null || receipt || outbound,
      'PHYSICAL_SOURCE_NOT_ELIGIBLE',
    );
    requirePhysical(product.inventoryTracking === 'QUANTITY');
    requirePhysical(
      receipt ||
        product.lotTracking !== 'REQUIRED' ||
        key.inventoryBatchId !== null,
    );
    requirePhysical(
      receipt ||
        product.lotTracking !== 'NONE' ||
        key.inventoryBatchId === null,
    );
    const batch = key.inventoryBatchId
      ? batches.get(key.inventoryBatchId)
      : undefined;
    if (key.inventoryBatchId) {
      requirePhysical(batch, 'INVENTORY_BATCH_NOT_FOUND');
      requirePhysical(
        batch.productId === product.id && batch.companyId === product.companyId,
        'INVENTORY_BATCH_PRODUCT_MISMATCH',
      );
      assertNotExpired(storedExpirationDay(batch.expirationDate));
    }
    if (key.state === 'AVAILABLE') {
      requirePhysical(
        product.isActive && (!batch || batch.isActive),
        'PHYSICAL_SOURCE_NOT_ELIGIBLE',
      );
    }
  }
}
