
import { describe, expect, it } from 'vitest';

import {
  canSetHealthcarePreferredHospital,
  canEditHealthcareMasters,
} from './erp-role-access';

describe('Healthcare preferred hospital permissions', () => {
  it.each(['ADMIN', 'MANAGER'] as const)(
    'allows %s to set a preferred hospital',
    (role) => {
      expect(
        canSetHealthcarePreferredHospital(role),
      ).toBe(true);
    },
  );

  it.each(['SALES', 'WAREHOUSE'] as const)(
    'denies %s from setting a preferred hospital',
    (role) => {
      expect(
        canSetHealthcarePreferredHospital(role),
      ).toBe(false);
    },
  );

  it.each([null, undefined])(
    'denies unresolved role %s',
    (role) => {
      expect(
        canSetHealthcarePreferredHospital(role),
      ).toBe(false);
    },
  );

  it('preserves SALES master edit permissions without granting preference mutation', () => {
    expect(
      canEditHealthcareMasters('SALES'),
    ).toBe(true);

    expect(
      canSetHealthcarePreferredHospital('SALES'),
    ).toBe(false);
  });
});
