import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  clearAuthenticatedSessionCache,
  type UserRole,
} from '@/app/auth-session';
import { api } from '@/services/api';
import type {
  HealthcareAffiliationDetail,
  HealthcareAffiliationListResponse,
  HealthcareDoctorHospitalAffiliation,
} from '@/services/healthcare-affiliations';

import DoctorsPage from './page';

vi.mock('@/services/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

vi.mock('@/services/errors', async (importOriginal) => ({
  getApiErrorStatus:
    (await importOriginal<typeof import('@/services/errors')>()).getApiErrorStatus,
  getApiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
  isForbiddenError: (error: unknown) =>
    Boolean(
      error &&
        typeof error === 'object' &&
        'response' in error &&
        (error as { response?: { status?: number } }).response?.status === 403,
    ),
}));

const doctor = {
  id: 'doctor-1',
  firstName: 'Ana',
  lastName: 'Torres',
  specialty: 'Cardiología',
  phone: '6625551000',
  email: 'ana@hospital.test',
  isActive: true,
  createdAt: '2026-09-10T00:00:00.000Z',
  updatedAt: '2026-09-10T00:00:00.000Z',
};

const inactiveDoctor = {
  ...doctor,
  id: 'doctor-2',
  firstName: 'Bruno',
  lastName: 'López',
  specialty: 'Traumatología',
  isActive: false,
};

const doctorDetail = {
  ...doctor,
  notes: 'Atiende por la mañana.',
  affiliationSummary: { active: 2, total: 3 },
};

const refreshedDoctorDetail = {
  ...doctorDetail,
  notes: 'Horario actualizado por el servidor.',
};

const preferredAffiliation: HealthcareDoctorHospitalAffiliation = {
  id: 'affiliation-1',
  companyId: 'company-1',
  doctorId: doctor.id,
  hospitalId: 'hospital-1',
  isActive: true,
  isPreferred: true,
  notes: null,
  createdAt: doctor.createdAt,
  updatedAt: doctor.updatedAt,
  hospital: {
    id: 'hospital-1',
    name: 'Hospital Central',
    city: 'Hermosillo',
    state: 'Sonora',
    isActive: true,
  },
};

const eligibleAffiliation: HealthcareDoctorHospitalAffiliation = {
  ...preferredAffiliation,
  id: 'affiliation-2',
  hospitalId: 'hospital-2',
  isPreferred: false,
  hospital: {
    ...preferredAffiliation.hospital,
    id: 'hospital-2',
    name: 'Hospital San José',
  },
};

const historicalAffiliation: HealthcareDoctorHospitalAffiliation = {
  ...eligibleAffiliation,
  id: 'affiliation-3',
  hospitalId: 'hospital-3',
  isActive: false,
  hospital: {
    ...eligibleAffiliation.hospital,
    id: 'hospital-3',
    name: 'Hospital del Norte',
  },
};

const affiliationsPage: HealthcareAffiliationListResponse = {
  items: [preferredAffiliation, eligibleAffiliation, historicalAffiliation],
  pagination: { page: 1, pageSize: 10, totalItems: 3, totalPages: 1 },
};

const updatedAffiliationsPage: HealthcareAffiliationListResponse = {
  ...affiliationsPage,
  items: [
    { ...preferredAffiliation, isPreferred: false },
    { ...eligibleAffiliation, isPreferred: true },
    historicalAffiliation,
  ],
};

const preferenceResponse: { data: HealthcareAffiliationDetail } = {
  data: {
    ...eligibleAffiliation,
    isPreferred: true,
    doctor: {
      id: doctor.id,
      firstName: doctor.firstName,
      lastName: doctor.lastName,
      specialty: doctor.specialty,
      isActive: doctor.isActive,
    },
  },
};

const doctorDetailPath = `/healthcare/doctors/${doctor.id}`;
const affiliationsPath = `${doctorDetailPath}/hospitals`;
const affiliationQuery = {
  params: { page: 1, pageSize: 10, status: 'ALL' },
  timeout: 15_000,
};
const preferenceAction = /establecer .+ como preferido/i;
const doctorDialogName = 'Detalle del médico';
const preferenceDialogName = 'Establecer hospital preferido';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function authResponse(role: UserRole) {
  return {
    data: {
      id: `${role.toLowerCase()}-1`,
      companyId: 'company-1',
      email: `${role.toLowerCase()}@test.test`,
      firstName: role,
      lastName: 'Test',
      role,
      companyTimezone: 'America/Hermosillo',
    },
  } as never;
}

function pageResponse(items = [doctor], totalItems = items.length) {
  return {
    data: {
      items,
      pagination: {
        page: 1,
        pageSize: 25,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / 25),
      },
    },
  } as never;
}

function configureApi(
  role: UserRole = 'ADMIN',
  items = [doctor],
  {
    getDoctorDetail = async () => ({ data: doctorDetail }),
    getAffiliations = async () => ({ data: affiliationsPage }),
  } = {},
) {
  vi.mocked(api.get).mockImplementation(async (url) => {
    const path = String(url);
    if (path === '/auth/me') return authResponse(role);
    if (path === '/healthcare/doctors') return pageResponse(items);
    if (path === doctorDetailPath) return (await getDoctorDetail()) as never;
    if (path === affiliationsPath) return (await getAffiliations()) as never;
    if (path === `/healthcare/doctors/${inactiveDoctor.id}`) {
      return {
        data: {
          ...inactiveDoctor,
          notes: null,
          affiliationSummary: { active: 0, total: 1 },
        },
      } as never;
    }
    throw new Error(`Unexpected endpoint ${path}`);
  });
  vi.mocked(api.post).mockResolvedValue({
    data: { outcome: 'CREATED', data: doctorDetail },
  } as never);
  vi.mocked(api.patch).mockResolvedValue({
    data: { outcome: 'UPDATED', data: doctorDetail },
  } as never);
}

async function renderDoctors(role: UserRole = 'ADMIN') {
  configureApi(role);
  render(<DoctorsPage />);
  await screen.findByText('Ana Torres');
}

async function openAction(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  action: 'Ver detalle' | 'Editar' | 'Cambiar estado',
) {
  const row = screen.getByText(name).closest('tr');
  if (!row) throw new Error(`Missing row for ${name}`);

  await user.click(
    within(row).getByRole('button', {
      name: `Acciones del médico ${name}`,
    }),
  );
  await user.click(screen.getByRole('menuitem', { name: action }));
}

function listCalls() {
  return vi
    .mocked(api.get)
    .mock.calls.filter(([url]) => String(url) === '/healthcare/doctors');
}

async function openDoctorAffiliations(user: ReturnType<typeof userEvent.setup>) {
  render(<DoctorsPage />);
  await screen.findByText('Ana Torres');
  await openAction(user, 'Ana Torres', 'Ver detalle');
  const dialog = within(await screen.findByRole('dialog', { name: doctorDialogName }));
  await dialog.findByText(eligibleAffiliation.hospital.name);
  return dialog;
}

function hospitalRow(dialog: ReturnType<typeof within>, name: string) {
  const row = dialog.getByText(name).closest('li');
  if (!row) throw new Error(`Missing affiliation row for ${name}`);
  return within(row);
}

async function openPreferenceConfirmation(
  user: ReturnType<typeof userEvent.setup>,
  dialog: ReturnType<typeof within>,
) {
  await user.click(dialog.getByRole('button', {
    name: `Establecer ${eligibleAffiliation.hospital.name} como preferido`,
  }));
  const confirmation = within(await screen.findByRole('dialog', {
    name: preferenceDialogName,
  }));
  expect(confirmation.getByText(eligibleAffiliation.hospital.name)).toBeTruthy();
  expect(api.post).not.toHaveBeenCalled();
  return confirmation;
}

describe('DoctorsPage', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearAuthenticatedSessionCache();
    vi.resetAllMocks();
    window.localStorage.clear();
    consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    cleanup();
    clearAuthenticatedSessionCache();
    window.localStorage.clear();
  });

  it('renderiza lista, especialidad, estado y detalle sin exponer datos internos', async () => {
    const user = userEvent.setup();
    configureApi();
    render(<DoctorsPage />);

    expect(screen.getByText('Cargando médicos...')).toBeTruthy();
    expect(await screen.findByText('Ana Torres')).toBeTruthy();
    expect(screen.getByText('Cardiología')).toBeTruthy();
    expect(screen.getByLabelText('Estado del médico: Activo')).toBeTruthy();

    await openAction(user, 'Ana Torres', 'Ver detalle');

    expect(await screen.findByText('Atiende por la mañana.')).toBeTruthy();
    expect(screen.getByText('Afiliaciones activas')).toBeTruthy();
    expect(screen.getByText('Afiliaciones totales')).toBeTruthy();
    expect(screen.queryByText('company-1')).toBeNull();
    expect(api.get).toHaveBeenCalledWith('/healthcare/doctors/doctor-1', {
      timeout: 15_000,
    });
  });

  it('mantiene búsqueda, filtro y paginación en el contrato server-side', async () => {
    const user = userEvent.setup();
    configureApi();
    vi.mocked(api.get).mockImplementation(async (url, config) => {
      if (String(url) === '/auth/me') return authResponse('ADMIN');
      if (String(url) === '/healthcare/doctors') {
        const params = (config as { params?: { page?: number; pageSize?: number } })
          ?.params;
        return {
          data: {
            items: [doctor],
            pagination: {
              page: params?.page ?? 1,
              pageSize: params?.pageSize ?? 25,
              totalItems: 60,
              totalPages: 3,
            },
          },
        } as never;
      }
      throw new Error(`Unexpected endpoint ${String(url)}`);
    });

    render(<DoctorsPage />);
    await screen.findByText('Ana Torres');

    await user.type(
      screen.getByRole('searchbox', { name: 'Buscar médicos' }),
      '  cardiología  ',
    );
    await waitFor(() =>
      expect(listCalls().at(-1)?.[1]).toMatchObject({
        params: {
          page: 1,
          pageSize: 25,
          status: 'ACTIVE',
          search: 'cardiología',
        },
      }),
    );

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Estado' }),
      'ALL',
    );
    await waitFor(() =>
      expect(listCalls().at(-1)?.[1]).toMatchObject({
        params: expect.objectContaining({ page: 1, status: 'ALL' }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() =>
      expect(listCalls().at(-1)?.[1]).toMatchObject({
        params: expect.objectContaining({ page: 2 }),
      }),
    );
  });

  it('muestra estado vacío y recupera un error con retry', async () => {
    let listRequest = 0;
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (String(url) === '/auth/me') return authResponse('ADMIN');
      listRequest += 1;
      if (listRequest === 1) throw new Error('Médicos no disponibles');
      return pageResponse([]);
    });

    render(<DoctorsPage />);
    expect(await screen.findByText('Médicos no disponibles')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Sin médicos activos')).toBeTruthy();
    expect(listRequest).toBe(2);
  });

  it.each(['ADMIN', 'MANAGER'] as const)(
    'permite create/edit/lifecycle a %s',
    async (role) => {
      const user = userEvent.setup();
      await renderDoctors(role);

      expect(screen.getByRole('button', { name: 'Nuevo médico' })).toBeTruthy();
      const row = screen.getByText('Ana Torres').closest('tr');
      await user.click(
        within(row as HTMLTableRowElement).getByRole('button', {
          name: 'Acciones del médico Ana Torres',
        }),
      );
      expect(screen.getByRole('menuitem', { name: 'Editar' })).toBeTruthy();
      expect(
        screen.getByRole('menuitem', { name: 'Cambiar estado' }),
      ).toBeTruthy();
    },
  );

  it('permite crear/editar a SALES pero oculta y no dispara lifecycle', async () => {
    const user = userEvent.setup();
    await renderDoctors('SALES');

    expect(screen.getByRole('button', { name: 'Nuevo médico' })).toBeTruthy();
    const row = screen.getByText('Ana Torres').closest('tr');
    await user.click(
      within(row as HTMLTableRowElement).getByRole('button', {
        name: 'Acciones del médico Ana Torres',
      }),
    );
    expect(screen.getByRole('menuitem', { name: 'Editar' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Cambiar estado' })).toBeNull();
    expect(api.post).not.toHaveBeenCalledWith(
      '/healthcare/doctors/doctor-1/deactivate',
    );
  });

  it('deja WAREHOUSE en lectura con detalle, sin create/edit/lifecycle', async () => {
    const user = userEvent.setup();
    await renderDoctors('WAREHOUSE');

    expect(screen.queryByRole('button', { name: 'Nuevo médico' })).toBeNull();
    const row = screen.getByText('Ana Torres').closest('tr');
    await user.click(
      within(row as HTMLTableRowElement).getByRole('button', {
        name: 'Acciones del médico Ana Torres',
      }),
    );
    expect(screen.getByRole('menuitem', { name: 'Ver detalle' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Cambiar estado' })).toBeNull();
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'MANAGER'] as const)(
    'permite a %s consultar afiliaciones y confirmar el hospital preferido',
    async (role) => {
      const user = userEvent.setup();
      const getAffiliations = vi.fn()
        .mockResolvedValueOnce({ data: affiliationsPage })
        .mockResolvedValue({ data: updatedAffiliationsPage });
      configureApi(role, [doctor], { getAffiliations });
      vi.mocked(api.post).mockResolvedValueOnce(preferenceResponse as never);

      const dialog = await openDoctorAffiliations(user);
      expect(api.get).toHaveBeenCalledWith(affiliationsPath, affiliationQuery);
      expect(hospitalRow(dialog, preferredAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
      const historical = hospitalRow(dialog, historicalAffiliation.hospital.name);
      expect(historical.getByText('Inactivo')).toBeTruthy();
      expect(historical.queryByRole('button', { name: preferenceAction })).toBeNull();
      expect(api.post).not.toHaveBeenCalled();

      const confirmation = await openPreferenceConfirmation(user, dialog);
      await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));

      await waitFor(() => {
        expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
          .getByText('Preferido')).toBeTruthy();
      });
      expect(api.post).toHaveBeenCalledExactlyOnceWith(
        '/healthcare/doctor-hospital-affiliations/affiliation-2/prefer',
        undefined,
        { timeout: 20_000 },
      );
    },
  );

  it.each(['SALES', 'WAREHOUSE'] as const)(
    'permite a %s consultar afiliaciones sin modificar la preferencia',
    async (role) => {
      const user = userEvent.setup();
      configureApi(role);

      const dialog = await openDoctorAffiliations(user);

      expect(api.get).toHaveBeenCalledWith(affiliationsPath, affiliationQuery);
      expect(hospitalRow(dialog, preferredAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
      expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
        .getByText('Activo')).toBeTruthy();
      expect(hospitalRow(dialog, historicalAffiliation.hospital.name)
        .getByText('Inactivo')).toBeTruthy();
      expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
      expect(api.post).not.toHaveBeenCalled();
    },
  );

  it('cierra con Escape sólo la confirmación y conserva el detalle sin POST', async () => {
    const user = userEvent.setup();
    configureApi();
    const dialog = await openDoctorAffiliations(user);
    await openPreferenceConfirmation(user, dialog);

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: preferenceDialogName })).toBeNull();
    expect(screen.getByRole('dialog', { name: doctorDialogName })).toBeTruthy();
    expect(dialog.getByText(doctorDetail.notes)).toBeTruthy();
    expect(dialog.getByRole('button', { name: preferenceAction })).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('bloquea el detalle durante el POST y la recarga del médico', async () => {
    const user = userEvent.setup();
    const pendingPost = deferred<typeof preferenceResponse>();
    const pendingDoctor = deferred<{ data: typeof doctorDetail }>();
    const getDoctorDetail = vi.fn()
      .mockResolvedValueOnce({ data: doctorDetail })
      .mockReturnValueOnce(pendingDoctor.promise);
    const getAffiliations = vi.fn()
      .mockResolvedValueOnce({ data: affiliationsPage })
      .mockResolvedValueOnce({ data: updatedAffiliationsPage });
    configureApi('ADMIN', [doctor], { getDoctorDetail, getAffiliations });
    vi.mocked(api.post).mockReturnValueOnce(pendingPost.promise as never);
    const dialog = await openDoctorAffiliations(user);
    const confirmation = await openPreferenceConfirmation(user, dialog);

    await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(getDoctorDetail).toHaveBeenCalledTimes(1);
    expect(dialog.queryByRole('button', { name: 'Cerrar modal' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: doctorDialogName })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: preferenceDialogName })).toBeTruthy();

    await act(async () => pendingPost.resolve(preferenceResponse));

    expect(getDoctorDetail).toHaveBeenCalledTimes(2);
    expect(dialog.queryByRole('button', { name: 'Cerrar modal' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: doctorDialogName })).toBeTruthy();
    expect(dialog.getByText(doctorDetail.notes)).toBeTruthy();
    expect(hospitalRow(dialog, preferredAffiliation.hospital.name)
      .getByText('Preferido')).toBeTruthy();

    await act(async () => pendingDoctor.resolve({ data: refreshedDoctorDetail }));

    expect(await dialog.findByText(refreshedDoctorDetail.notes)).toBeTruthy();
    expect(dialog.queryByText(doctorDetail.notes)).toBeNull();
    await waitFor(() => {
      expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
    });
    expect(hospitalRow(dialog, preferredAffiliation.hospital.name)
      .queryByText('Preferido')).toBeNull();
    expect(getAffiliations).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: preferenceDialogName })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Cerrar modal' }));
    expect(screen.queryByRole('dialog', { name: doctorDialogName })).toBeNull();
  });

  it('advierte si falla la recarga, bloquea mutaciones y recupera con Actualizar médico', async () => {
    const user = userEvent.setup();
    const getDoctorDetail = vi.fn()
      .mockResolvedValueOnce({ data: doctorDetail })
      .mockRejectedValueOnce(new AxiosError('Detalle temporalmente no disponible', 'ETIMEDOUT'))
      .mockResolvedValueOnce({ data: refreshedDoctorDetail });
    const getAffiliations = vi.fn()
      .mockResolvedValueOnce({ data: affiliationsPage })
      .mockResolvedValue({ data: updatedAffiliationsPage });
    configureApi('ADMIN', [doctor], { getDoctorDetail, getAffiliations });
    vi.mocked(api.post).mockResolvedValueOnce(preferenceResponse as never);
    const dialog = await openDoctorAffiliations(user);
    const confirmation = await openPreferenceConfirmation(user, dialog);

    await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));

    const warning = await dialog.findByRole('alert');
    expect(warning.textContent).toContain('El estado del médico no está actualizado.');
    expect(warning.textContent).toContain('Detalle temporalmente no disponible');
    await waitFor(() => {
      expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
    });
    expect(getDoctorDetail).toHaveBeenCalledTimes(2);
    expect(dialog.getByText(doctorDetail.notes)).toBeTruthy();
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: preferenceDialogName })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Cerrar modal' })).toBeTruthy();
    expect(dialog.getByRole('status').textContent).toContain(
      'El servidor confirmó el cambio de hospital preferido.',
    );

    await user.click(dialog.getByRole('button', { name: 'Actualizar médico' }));

    expect(await dialog.findByText(refreshedDoctorDetail.notes)).toBeTruthy();
    expect(getDoctorDetail).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.get).mock.calls.filter(([path]) => path === doctorDetailPath))
      .toEqual(Array.from({ length: 3 }, () => [doctorDetailPath, { timeout: 15_000 }]));
    await waitFor(() => {
      expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(hospitalRow(dialog, preferredAffiliation.hospital.name)
      .getByRole('button', { name: preferenceAction })).toBeTruthy();
  });

  it.each([
    ['ECONNABORTED', updatedAffiliationsPage, eligibleAffiliation],
    ['ETIMEDOUT', affiliationsPage, preferredAffiliation],
    ['ERR_NETWORK', affiliationsPage, preferredAffiliation],
  ] as const)(
    'trata %s en el POST como incierto y muestra la preferencia leída del servidor',
    async (code, recoveredPage, recoveredPreferred) => {
      const user = userEvent.setup();
      const pendingAffiliations = deferred<{ data: HealthcareAffiliationListResponse }>();
      const getDoctorDetail = vi.fn()
        .mockResolvedValueOnce({ data: doctorDetail })
        .mockResolvedValueOnce({ data: refreshedDoctorDetail });
      const getAffiliations = vi.fn()
        .mockResolvedValueOnce({ data: affiliationsPage })
        .mockReturnValueOnce(pendingAffiliations.promise);
      configureApi('ADMIN', [doctor], { getDoctorDetail, getAffiliations });
      vi.mocked(api.post).mockRejectedValueOnce(new AxiosError('Sin respuesta', code));

      const dialog = await openDoctorAffiliations(user);
      const confirmation = await openPreferenceConfirmation(user, dialog);
      await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));

      expect(getDoctorDetail).toHaveBeenCalledTimes(2);
      expect(getAffiliations).toHaveBeenCalledTimes(2);
      expect(dialog.getByText(/todavía podría aplicarlo después de la consulta/i)).toBeTruthy();
      expect(dialog.queryByText('Preferido')).toBeNull();
      expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
      expect(dialog.queryByRole('button', { name: 'Cerrar modal' })).toBeNull();
      await user.keyboard('{Escape}');
      expect(screen.getByRole('dialog', { name: preferenceDialogName })).toBeTruthy();
      expect(screen.getByRole('dialog', { name: doctorDialogName })).toBeTruthy();

      await act(async () => pendingAffiliations.resolve({ data: recoveredPage }));

      expect(dialog.getByText(refreshedDoctorDetail.notes)).toBeTruthy();
      expect(hospitalRow(dialog, recoveredPreferred.hospital.name).getByText('Preferido')).toBeTruthy();
      expect(dialog.getAllByText('Preferido')).toHaveLength(1);
      expect(dialog.queryByText(/el servidor confirmó/i)).toBeNull();
      expect(dialog.getByText(/todavía podría aplicarlo después de la consulta/i)).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: preferenceDialogName })).toBeNull();
      await user.click(dialog.getByRole('button', { name: 'Cerrar modal' }));
      expect(screen.queryByRole('dialog', { name: doctorDialogName })).toBeNull();
      expect(api.post).toHaveBeenCalledTimes(1);
    },
  );

  it('habilita acciones sólo después de recuperar afiliaciones y médico tras un POST incierto', async () => {
    const user = userEvent.setup();
    const getDoctorDetail = vi.fn()
      .mockResolvedValueOnce({ data: doctorDetail })
      .mockRejectedValueOnce(new AxiosError('El detalle no respondió', 'ETIMEDOUT'))
      .mockResolvedValueOnce({ data: refreshedDoctorDetail });
    const getAffiliations = vi.fn()
      .mockResolvedValueOnce({ data: affiliationsPage })
      .mockRejectedValueOnce(new AxiosError('Las afiliaciones no respondieron', 'ECONNABORTED'))
      .mockResolvedValue({ data: updatedAffiliationsPage });
    configureApi('MANAGER', [doctor], { getDoctorDetail, getAffiliations });
    vi.mocked(api.post).mockRejectedValueOnce(new AxiosError('El POST no respondió', 'ECONNABORTED'));

    const dialog = await openDoctorAffiliations(user);
    const confirmation = await openPreferenceConfirmation(user, dialog);
    await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));

    expect(await dialog.findByText('Las afiliaciones no respondieron')).toBeTruthy();
    expect(dialog.getByText(/el detalle no respondió/i)).toBeTruthy();
    expect(dialog.queryByText(doctorDetail.notes)).toBeNull();
    expect(dialog.queryByText('Preferido')).toBeNull();
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
    expect(screen.queryByRole('dialog', { name: preferenceDialogName })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Cerrar modal' })).toBeTruthy();

    await user.click(dialog.getByRole('button', { name: 'Reintentar' }));
    await dialog.findByText(eligibleAffiliation.hospital.name);
    expect(hospitalRow(dialog, eligibleAffiliation.hospital.name).getByText('Preferido')).toBeTruthy();
    expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
      .getByText('Actividad sin confirmar')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();

    await user.click(dialog.getByRole('button', { name: 'Actualizar médico' }));
    expect(await dialog.findByText(refreshedDoctorDetail.notes)).toBeTruthy();
    expect(await dialog.findByRole('button', { name: preferenceAction })).toBeTruthy();
    expect(dialog.getByText(/todavía podría aplicarlo después de la consulta/i)).toBeTruthy();
    expect(dialog.queryByText(/el estado del médico no está actualizado/i)).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(getDoctorDetail).toHaveBeenCalledTimes(3);
    expect(getAffiliations).toHaveBeenCalledTimes(4);
  });

  it('mantiene el bloqueo mientras Actualizar médico está pendiente y si vuelven a fallar las recargas', async () => {
    const user = userEvent.setup();
    const pendingRetry = deferred<{ data: typeof doctorDetail }>();
    const retryFailure = new Error('La consulta del médico sigue sin responder');
    const getDoctorDetail = vi.fn()
      .mockResolvedValueOnce({ data: doctorDetail })
      .mockRejectedValueOnce(new Error('Detalle temporalmente no disponible'))
      .mockReturnValueOnce(pendingRetry.promise)
      .mockRejectedValueOnce(new Error('El segundo reintento tampoco respondió'));
    configureApi('ADMIN', [doctor], { getDoctorDetail });
    vi.mocked(api.post).mockResolvedValueOnce(preferenceResponse as never);
    const dialog = await openDoctorAffiliations(user);
    const confirmation = await openPreferenceConfirmation(user, dialog);

    await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));
    await user.click(await dialog.findByRole('button', { name: 'Actualizar médico' }));

    expect(getDoctorDetail).toHaveBeenCalledTimes(3);
    expect(dialog.getByText('Cargando médico...')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();

    await act(async () => pendingRetry.reject(retryFailure));

    expect((await dialog.findByRole('alert')).textContent).toContain(retryFailure.message);
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Reintentar' }));

    expect((await dialog.findByRole('alert')).textContent).toContain(
      'El segundo reintento tampoco respondió',
    );
    expect(getDoctorDetail).toHaveBeenCalledTimes(4);
    expect(vi.mocked(api.get).mock.calls.filter(([path]) => path === doctorDetailPath))
      .toEqual(Array.from({ length: 4 }, () => [doctorDetailPath, { timeout: 15_000 }]));
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('recupera el detalle sin habilitar preferencia si el médico fue desactivado', async () => {
    const user = userEvent.setup();
    const deactivatedDoctorDetail = {
      ...refreshedDoctorDetail,
      isActive: false,
    };
    const getDoctorDetail = vi.fn()
      .mockResolvedValueOnce({ data: doctorDetail })
      .mockRejectedValueOnce(new Error('Detalle temporalmente no disponible'))
      .mockResolvedValueOnce({ data: deactivatedDoctorDetail });
    const getAffiliations = vi.fn()
      .mockResolvedValueOnce({ data: affiliationsPage })
      .mockResolvedValueOnce({ data: updatedAffiliationsPage })
      .mockResolvedValueOnce({
        data: {
          ...affiliationsPage,
          items: affiliationsPage.items.map((affiliation) => ({
            ...affiliation,
            isPreferred: false,
          })),
        },
      });
    configureApi('ADMIN', [doctor], { getDoctorDetail, getAffiliations });
    vi.mocked(api.post).mockResolvedValueOnce(preferenceResponse as never);
    const dialog = await openDoctorAffiliations(user);
    const confirmation = await openPreferenceConfirmation(user, dialog);

    await user.click(confirmation.getByRole('button', { name: 'Establecer preferido' }));
    await waitFor(() => {
      expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
        .getByText('Preferido')).toBeTruthy();
    });
    await user.click(await dialog.findByRole('button', { name: 'Actualizar médico' }));

    expect(await dialog.findByText(deactivatedDoctorDetail.notes)).toBeTruthy();
    await dialog.findByText(eligibleAffiliation.hospital.name);
    expect(getDoctorDetail).toHaveBeenCalledTimes(3);
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(hospitalRow(dialog, eligibleAffiliation.hospital.name)
      .getByText('Inactivo')).toBeTruthy();
    expect(dialog.queryByText('Preferido')).toBeNull();
    expect(dialog.queryByRole('button', { name: preferenceAction })).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('muestra candidatos y cancelar duplicate review no realiza confirmación', async () => {
    const user = userEvent.setup();
    await renderDoctors();
    vi.mocked(api.post).mockResolvedValueOnce({
      data: {
        outcome: 'DUPLICATE_REVIEW_REQUIRED',
        resourceType: 'DOCTOR',
        candidates: [
          {
            id: 'candidate-1',
            firstName: 'Julia',
            lastName: 'Mora',
            specialty: 'Pediatría',
            phone: null,
            email: 'julia@test.test',
            isActive: true,
          },
        ],
      },
    } as never);

    await user.click(screen.getByRole('button', { name: 'Nuevo médico' }));
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), ' Julia ');
    await user.type(screen.getByRole('textbox', { name: 'Apellido' }), ' Mora ');
    await user.type(
      screen.getByRole('textbox', { name: 'Especialidad' }),
      ' Pediatría ',
    );
    await user.click(screen.getByRole('button', { name: 'Registrar médico' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/healthcare/doctors', {
        firstName: 'Julia',
        lastName: 'Mora',
        specialty: 'Pediatría',
        phone: null,
        email: null,
        notes: null,
      }),
    );
    const duplicateDialog = await screen.findByRole('dialog', {
      name: 'Revisar posible duplicado',
    });
    expect(within(duplicateDialog).getByText('Julia Mora')).toBeTruthy();
    expect(within(duplicateDialog).getByText(/Aún no se ha creado/)).toBeTruthy();
    expect(api.post).toHaveBeenCalledTimes(1);
    await user.click(
      within(duplicateDialog).getByRole('button', { name: 'Cancelar' }),
    );
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('heading', { name: 'Nuevo médico' }),
    ).toBeTruthy();
    expect(screen.queryByText('Médico registrado correctamente.')).toBeNull();

    const payload = vi.mocked(api.post).mock.calls.at(-1)?.[1] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty('companyId');
    expect(payload).not.toHaveProperty('isActive');
    expect(payload).not.toHaveProperty('searchKey');
    expect(payload).not.toHaveProperty('confirmPossibleDuplicate');
  });

  it('confirma duplicate review sólo después de una acción explícita', async () => {
    const user = userEvent.setup();
    await renderDoctors();
    vi.mocked(api.post).mockResolvedValueOnce({
      data: {
        outcome: 'DUPLICATE_REVIEW_REQUIRED',
        resourceType: 'DOCTOR',
        candidates: [
          {
            id: 'candidate-1',
            firstName: 'Julia',
            lastName: 'Mora',
            specialty: 'Pediatría',
            phone: null,
            email: null,
            isActive: true,
          },
        ],
      },
    } as never);

    await user.click(screen.getByRole('button', { name: 'Nuevo médico' }));
    await user.type(screen.getByRole('textbox', { name: 'Nombre' }), 'Julia');
    await user.type(screen.getByRole('textbox', { name: 'Apellido' }), 'Mora');
    await user.type(
      screen.getByRole('textbox', { name: 'Especialidad' }),
      'Pediatría',
    );
    await user.click(screen.getByRole('button', { name: 'Registrar médico' }));

    const duplicateDialog = await screen.findByRole('dialog', {
      name: 'Revisar posible duplicado',
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    await user.click(
      within(duplicateDialog).getByRole('button', {
        name: 'Crear de todos modos',
      }),
    );

    await waitFor(() =>
      expect(api.post).toHaveBeenLastCalledWith('/healthcare/doctors', {
        firstName: 'Julia',
        lastName: 'Mora',
        specialty: 'Pediatría',
        phone: null,
        email: null,
        notes: null,
        confirmPossibleDuplicate: true,
      }),
    );
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it('edita sólo valores intencionalmente cambiados y permite limpiar nullable', async () => {
    const user = userEvent.setup();
    await renderDoctors();
    await openAction(user, 'Ana Torres', 'Editar');

    const phone = await screen.findByRole('textbox', { name: 'Teléfono' });
    await user.clear(phone);
    const specialty = screen.getByRole('textbox', { name: 'Especialidad' });
    await user.clear(specialty);
    await user.type(specialty, 'Medicina interna');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/healthcare/doctors/doctor-1', {
        specialty: 'Medicina interna',
        phone: null,
      }),
    );
  });

  it('usa lifecycle explícito para desactivar y reactivar', async () => {
    const user = userEvent.setup();
    configureApi('ADMIN', [doctor, inactiveDoctor]);
    render(<DoctorsPage />);
    await screen.findByText('Ana Torres');

    await openAction(user, 'Ana Torres', 'Cambiar estado');
    await user.click(screen.getByRole('button', { name: 'Desactivar' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/healthcare/doctors/doctor-1/deactivate',
      ),
    );

    await openAction(user, 'Bruno López', 'Cambiar estado');
    await user.click(screen.getByRole('button', { name: 'Reactivar' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/healthcare/doctors/doctor-2/reactivate',
      ),
    );
  });

  it('presenta un 403 sin borrar la sesión', async () => {
    window.localStorage.setItem('token', 'valid-token');
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (String(url) === '/auth/me') return authResponse('WAREHOUSE');
      throw { response: { status: 403 } };
    });

    render(<DoctorsPage />);

    expect(
      await screen.findByRole('heading', { name: 'Sin permisos' }),
    ).toBeTruthy();
    expect(window.localStorage.getItem('token')).toBe('valid-token');
  });
});
