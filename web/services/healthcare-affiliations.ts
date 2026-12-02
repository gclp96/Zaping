
import { api } from './api';

const AFFILIATION_LIST_TIMEOUT_MS = 15_000;
const PREFERRED_HOSPITAL_TIMEOUT_MS = 20_000;

export type HealthcareAffiliationStatus =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'ALL';

export type HealthcareAffiliatedHospital = {
  id: string;
  name: string;
  city: string;
  state: string;
  isActive: boolean;
};

export type HealthcareAffiliatedDoctor = {
  id: string;
  firstName: string;
  lastName: string;
  specialty: string;
  isActive: boolean;
};

export type HealthcareDoctorHospitalAffiliation = {
  id: string;
  companyId: string;
  doctorId: string;
  hospitalId: string;
  isActive: boolean;
  isPreferred: boolean;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  hospital: HealthcareAffiliatedHospital;
};

export type HealthcareAffiliationDetail =
  HealthcareDoctorHospitalAffiliation & {
    doctor: HealthcareAffiliatedDoctor;
  };

export type HealthcareAffiliationListQuery = {
  page: number;
  pageSize: number;
  status: HealthcareAffiliationStatus;
  search?: string;
};

export type HealthcareAffiliationListResponse = {
  items: HealthcareDoctorHospitalAffiliation[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
};

export async function listDoctorHospitalAffiliations(
  doctorId: string,
  query: HealthcareAffiliationListQuery,
): Promise<HealthcareAffiliationListResponse> {
  const response = await api.get<HealthcareAffiliationListResponse>(
    `/healthcare/doctors/${doctorId}/hospitals`,
    { params: query, timeout: AFFILIATION_LIST_TIMEOUT_MS },
  );

  return response.data;
}

export async function setPreferredHospital(
  affiliationId: string,
): Promise<HealthcareAffiliationDetail> {
  const response = await api.post<HealthcareAffiliationDetail>(
    `/healthcare/doctor-hospital-affiliations/${affiliationId}/prefer`,
    undefined,
    { timeout: PREFERRED_HOSPITAL_TIMEOUT_MS },
  );

  return response.data;
}
