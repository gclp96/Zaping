
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from './api';
import {
  listDoctorHospitalAffiliations,
  setPreferredHospital,
  type HealthcareDoctorHospitalAffiliation,
  type HealthcareAffiliationDetail,
  type HealthcareAffiliationListQuery,
  type HealthcareAffiliationListResponse,
} from './healthcare-affiliations';

vi.mock('./api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const affiliation: HealthcareDoctorHospitalAffiliation = {
  id: 'affiliation-1',
  companyId: 'company-1',
  doctorId: 'doctor-1',
  hospitalId: 'hospital-1',
  isActive: true,
  isPreferred: false,
  notes: null,
  createdAt: '2026-11-27T12:00:00.000Z',
  updatedAt: '2026-11-27T12:00:00.000Z',
  hospital: {
    id: 'hospital-1',
    name: 'Hospital Central',
    city: 'Hermosillo',
    state: 'Sonora',
    isActive: true,
  },
};

const preferredAffiliation: HealthcareAffiliationDetail = {
  ...affiliation,
  isPreferred: true,
  doctor: {
    id: 'doctor-1',
    firstName: 'Ana',
    lastName: 'Torres',
    specialty: 'Cardiologia',
    isActive: true,
  },
};

const query: HealthcareAffiliationListQuery = {
  page: 1,
  pageSize: 25,
  status: 'ALL',
};

const listResponse: HealthcareAffiliationListResponse = {
  items: [affiliation],
  pagination: {
    page: 1,
    pageSize: 25,
    totalItems: 1,
    totalPages: 1,
  },
};

describe('healthcare-affiliations service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads paginated doctor hospital affiliations', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: listResponse,
    });

    await expect(
      listDoctorHospitalAffiliations('doctor-1', query),
    ).resolves.toBe(listResponse);

    expect(api.get).toHaveBeenCalledExactlyOnceWith(
      '/healthcare/doctors/doctor-1/hospitals',
      { params: query, timeout: 15_000 },
    );
  });

  it('preserves search, pagination and status parameters', async () => {
    const filteredQuery: HealthcareAffiliationListQuery = {
      page: 2,
      pageSize: 10,
      status: 'ACTIVE',
      search: 'Central',
    };

    vi.mocked(api.get).mockResolvedValue({
      data: listResponse,
    });

    await listDoctorHospitalAffiliations(
      'doctor-1',
      filteredQuery,
    );

    expect(api.get).toHaveBeenCalledExactlyOnceWith(
      '/healthcare/doctors/doctor-1/hospitals',
      { params: filteredQuery, timeout: 15_000 },
    );
  });

  it('sets preference using the affiliation ID without a body', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: preferredAffiliation,
    });

    await expect(
      setPreferredHospital('affiliation-1'),
    ).resolves.toBe(preferredAffiliation);

    expect(api.post).toHaveBeenCalledExactlyOnceWith(
      '/healthcare/doctor-hospital-affiliations/affiliation-1/prefer',
      undefined,
      { timeout: 20_000 },
    );
  });

  it.each([401, 403, 404, 409, 500])(
    'propagates mutation HTTP error %s',
    async (status) => {
      const error = { response: { status } };

      vi.mocked(api.post).mockRejectedValue(error);

      await expect(
        setPreferredHospital('affiliation-1'),
      ).rejects.toBe(error);
    },
  );

  it('propagates affiliation loading errors', async () => {
    const error = new Error('Network error');

    vi.mocked(api.get).mockRejectedValue(error);

    await expect(
      listDoctorHospitalAffiliations('doctor-1', query),
    ).rejects.toBe(error);
  });

  it('propagates uncertain mutation outcomes without retrying', async () => {
    const error = new Error('Network error');

    vi.mocked(api.post).mockRejectedValue(error);

    await expect(
      setPreferredHospital('affiliation-1'),
    ).rejects.toBe(error);

    expect(api.post).toHaveBeenCalledTimes(1);
  });
});
