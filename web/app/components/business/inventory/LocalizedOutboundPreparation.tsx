'use client';

import LocalizedOutboundSelector from './LocalizedOutboundSelector';

import type {
  OutboundRequirement,
} from './localized-outbound-selection';

type LocalizedOutboundPreparationProps = {
  requirements?: readonly OutboundRequirement[];
};

// INV-V2-09: localized operation remains unavailable.
// INV-V2-10 will supply authorized position queries.
// Operational activation requires its own release gate.
//
// No API calls, fabricated inventory, mutation callbacks
// or fallback to legacy submission belong in this boundary.

export default function LocalizedOutboundPreparation({
  requirements,
}: LocalizedOutboundPreparationProps) {
  return (
    <LocalizedOutboundSelector
      capability={null}
      positions={[]}
      value={{
        warehouseId: '',
        sources: [],
      }}
      requirements={requirements}
      disabled
      onChange={() => undefined}
    />
  );
}
