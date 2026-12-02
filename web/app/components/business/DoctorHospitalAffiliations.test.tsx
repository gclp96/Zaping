
import {
  act,
  cleanup,
  fireEvent,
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

import type { UserRole } from '@/app/auth-session';

import {
  listDoctorHospitalAffiliations,
  setPreferredHospital,
  type HealthcareDoctorHospitalAffiliation,
  type HealthcareAffiliationDetail,
  type HealthcareAffiliationListResponse,
} from '@/services/healthcare-affiliations';

import DoctorHospitalAffiliations from './DoctorHospitalAffiliations';

vi.mock('@/services/healthcare-affiliations', () => ({
  listDoctorHospitalAffiliations: vi.fn(),
  setPreferredHospital: vi.fn(),
}));

const central: HealthcareDoctorHospitalAffiliation = {
  id: 'affiliation-1',
  companyId: 'company-1',
  doctorId: 'doctor-1',
  hospitalId: 'hospital-1',
  isActive: true,
  isPreferred: true,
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

const sanJose: HealthcareDoctorHospitalAffiliation = {
  ...central,
  id: 'affiliation-2',
  hospitalId: 'hospital-2',
  isPreferred: false,
  hospital: {
    ...central.hospital,
    id: 'hospital-2',
    name: 'Hospital San Jose',
  },
};

const inactive: HealthcareDoctorHospitalAffiliation = {
  ...central,
  id: 'affiliation-3',
  hospitalId: 'hospital-3',
  isActive: false,
  isPreferred: false,
  hospital: {
    ...central.hospital,
    id: 'hospital-3',
    name: 'Hospital del Norte',
  },
};

const inactiveHospital: HealthcareDoctorHospitalAffiliation = {
  ...sanJose,
  id: 'affiliation-4',
  hospitalId: 'hospital-4',
  hospital: {
    ...sanJose.hospital,
    id: 'hospital-4',
    name: 'Hospital Cerrado',
    isActive: false,
  },
};

const preferredResult: HealthcareAffiliationDetail = {
  ...sanJose,
  isPreferred: true,
  doctor: {
    id: 'doctor-1',
    firstName: 'Ana',
    lastName: 'Torres',
    specialty: 'Cardiologia',
    isActive: true,
  },
};

function listResponse(
  items = [central, sanJose, inactive, inactiveHospital],
  page = 1,
  totalItems = items.length,
): HealthcareAffiliationListResponse {
  return {
    items,
    pagination: {
      page,
      pageSize: 10,
      totalItems,
      totalPages: Math.ceil(totalItems / 10),
    },
  };
}

function renderComponent(
  role: UserRole | null = 'ADMIN',
  doctorIsActive = true,
) {
  return render(
    <DoctorHospitalAffiliations
      doctorId="doctor-1"
      doctorIsActive={doctorIsActive}
      role={role}
    />,
  );
}

function getPreferenceButton() {
  return screen.getByRole('button', {
    name: 'Establecer Hospital San Jose como preferido',
  });
}

function hospitalRow(name: string) {
  const row = screen.getByText(name).closest('li');

  if (!row) {
    throw new Error(`Missing hospital row: ${name}`);
  }

  return within(row);
}

async function openConfirmation(
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(getPreferenceButton());

  return within(
    await screen.findByRole('dialog', {
      name: 'Establecer hospital preferido',
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('DoctorHospitalAffiliations', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValue(listResponse());

    vi.mocked(setPreferredHospital)
      .mockResolvedValue(preferredResult);
  });

  afterEach(() => {
    cleanup();
  });

  it('loads affiliations using the default query', async () => {
    renderComponent();

    await screen.findByText('Hospital Central');

    expect(
      listDoctorHospitalAffiliations,
    ).toHaveBeenCalledExactlyOnceWith(
      'doctor-1',
      {
        page: 1,
        pageSize: 10,
        status: 'ALL',
      },
    );
  });

  it('displays the preferred hospital and effective status', async () => {
    renderComponent();

    await screen.findByText('Hospital Central');

    expect(
      hospitalRow('Hospital Central').getByText('Preferido'),
    ).toBeTruthy();

    expect(
      hospitalRow('Hospital del Norte').getByText('Inactivo'),
    ).toBeTruthy();

    expect(
      hospitalRow('Hospital Cerrado').getByText('Inactivo'),
    ).toBeTruthy();
  });

  it.each(['ADMIN', 'MANAGER'] as const)(
    'allows %s to set an eligible hospital as preferred',
    async (role) => {
      renderComponent(role);

      await screen.findByText('Hospital San Jose');

      expect(getPreferenceButton()).toBeTruthy();
    },
  );

  it.each(['SALES', 'WAREHOUSE', null] as const)(
    'prevents preference changes for role %s',
    async (role) => {
      renderComponent(role);

      await screen.findByText('Hospital Central');

      expect(screen.getByText('Preferido')).toBeTruthy();

      expect(
        screen.queryByRole('button', {
          name: /establecer .* como preferido/i,
        }),
      ).toBeNull();

      expect(setPreferredHospital).not.toHaveBeenCalled();
    },
  );

  it('does not offer preference changes for inactive resources', async () => {
    renderComponent();

    await screen.findByText('Hospital Central');

    for (const name of [
      'Hospital Central',
      'Hospital del Norte',
      'Hospital Cerrado',
    ]) {
      expect(
        hospitalRow(name).queryByRole('button', {
          name: /establecer/i,
        }),
      ).toBeNull();
    }
  });

  it('does not allow mutations when the doctor is inactive', async () => {
    renderComponent('ADMIN', false);

    await screen.findByText('Hospital San Jose');

    expect(
      screen.queryByRole('button', {
        name: /establecer .* como preferido/i,
      }),
    ).toBeNull();
  });

  it('cancels confirmation without sending a mutation', async () => {
    const user = userEvent.setup();

    renderComponent();

    await screen.findByText('Hospital San Jose');

    const dialog = await openConfirmation(user);

    expect(setPreferredHospital).not.toHaveBeenCalled();

    await user.click(
      dialog.getByRole('button', { name: 'Cancelar' }),
    );

    expect(
      screen.queryByRole('dialog'),
    ).toBeNull();

    expect(setPreferredHospital).not.toHaveBeenCalled();
  });

  it('confirms preference and refreshes authoritative state', async () => {
    const user = userEvent.setup();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValueOnce(listResponse())
      .mockResolvedValueOnce(
        listResponse([
          { ...central, isPreferred: false },
          { ...sanJose, isPreferred: true },
          inactive,
        ]),
      );

    renderComponent();

    await screen.findByText('Hospital San Jose');

    const dialog = await openConfirmation(user);

    await user.click(
      dialog.getByRole('button', {
        name: 'Establecer preferido',
      }),
    );

    await waitFor(() => {
      expect(
        hospitalRow('Hospital San Jose')
          .getByText('Preferido'),
      ).toBeTruthy();
    });

    expect(
      hospitalRow('Hospital Central')
        .queryByText('Preferido'),
    ).toBeNull();

    expect(setPreferredHospital)
      .toHaveBeenCalledExactlyOnceWith('affiliation-2');

    expect(listDoctorHospitalAffiliations)
      .toHaveBeenCalledTimes(2);
  });

  it('prevents duplicate submissions during mutation', async () => {
    const user = userEvent.setup();

    const pending = deferred<HealthcareAffiliationDetail>();

    vi.mocked(setPreferredHospital)
      .mockReturnValueOnce(pending.promise);

    renderComponent();

    await screen.findByText('Hospital San Jose');

    const dialog = await openConfirmation(user);

    const confirm = dialog.getByRole('button', {
      name: 'Establecer preferido',
    });

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(setPreferredHospital)
      .toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(preferredResult);
    });

    await screen.findByText(
      /servidor confirmó el cambio/i,
    );
  });

  it('displays an empty state without inferring a global preference', async () => {
    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValueOnce(listResponse([]));

    renderComponent();

    expect(
      await screen.findByText('Sin afiliaciones para mostrar'),
    ).toBeTruthy();

    expect(setPreferredHospital).not.toHaveBeenCalled();
  });

  it('recovers from an affiliation loading error', async () => {
    const user = userEvent.setup();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockRejectedValueOnce(
        new Error('Error de conexion'),
      );

    renderComponent();

    expect(
      await screen.findByRole('alert'),
    ).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: 'Reintentar' }),
    );

    expect(
      await screen.findByText('Hospital Central'),
    ).toBeTruthy();

    expect(listDoctorHospitalAffiliations)
      .toHaveBeenCalledTimes(2);
  });

  it('discards stale affiliations on GET timeout and restores actions after retry', async () => {
    const user = userEvent.setup();
    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValueOnce(listResponse())
      .mockRejectedValueOnce(new AxiosError('Tiempo de espera agotado', 'ECONNABORTED'))
      .mockResolvedValueOnce(listResponse([sanJose]));

    renderComponent();
    await screen.findByText('Hospital Central');
    await user.selectOptions(screen.getByLabelText('Estado de afiliación'), 'ACTIVE');

    expect((await screen.findByRole('alert')).textContent).toContain('Tiempo de espera agotado');
    expect(screen.queryByText('Cargando afiliaciones...')).toBeNull();
    expect(screen.queryByText('Hospital Central')).toBeNull();
    expect(screen.queryByRole('button', { name: /establecer .* como preferido/i })).toBeNull();
    expect(setPreferredHospital).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('button', {
      name: 'Establecer Hospital San Jose como preferido',
    })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listDoctorHospitalAffiliations).toHaveBeenCalledTimes(3);
  });

  it('applies search using the server-side query', async () => {
    const user = userEvent.setup();

    renderComponent();

    await screen.findByText('Hospital Central');

    await user.type(
      screen.getByRole('searchbox', {
        name: 'Buscar hospital',
      }),
      'Central',
    );

    await user.click(
      screen.getByRole('button', { name: 'Buscar' }),
    );

    await waitFor(() => {
      expect(listDoctorHospitalAffiliations)
        .toHaveBeenLastCalledWith('doctor-1', {
          page: 1,
          pageSize: 10,
          status: 'ALL',
          search: 'Central',
        });
    });
  });

  it('applies the active affiliation filter', async () => {
    const user = userEvent.setup();

    renderComponent();

    await screen.findByText('Hospital Central');

    await user.selectOptions(
      screen.getByRole('combobox'),
      'ACTIVE',
    );

    await waitFor(() => {
      expect(listDoctorHospitalAffiliations)
        .toHaveBeenLastCalledWith('doctor-1', {
          page: 1,
          pageSize: 10,
          status: 'ACTIVE',
        });
    });
  });

  it('requests the next server-side page', async () => {
    const user = userEvent.setup();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValueOnce(
        listResponse([central], 1, 11),
      )
      .mockResolvedValueOnce(
        listResponse([sanJose], 2, 11),
      );

    renderComponent();

    await screen.findByText('Hospital Central');

    await user.click(
      screen.getByRole('button', {
        name: 'Página siguiente de afiliaciones',
      }),
    );

    await screen.findByText('Hospital San Jose');

    expect(listDoctorHospitalAffiliations)
      .toHaveBeenLastCalledWith('doctor-1', {
        page: 2,
        pageSize: 10,
        status: 'ALL',
      });
  });

  it.each([403, 404, 409, 500])(
    'handles mutation HTTP error %s and reloads server state',
    async (status) => {
      const user = userEvent.setup();

      vi.mocked(setPreferredHospital)
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: { status },
        });

      renderComponent();

      await screen.findByText('Hospital San Jose');

      const dialog = await openConfirmation(user);

      await user.click(
        dialog.getByRole('button', {
          name: 'Establecer preferido',
        }),
      );

      expect(
        await screen.findByRole('alert'),
      ).toBeTruthy();

      await waitFor(() => {
        expect(listDoctorHospitalAffiliations)
          .toHaveBeenCalledTimes(2);
      });

      await screen.findByText('Hospital Central');

      expect(
        hospitalRow('Hospital Central')
          .getByText('Preferido'),
      ).toBeTruthy();

      expect(setPreferredHospital)
        .toHaveBeenCalledTimes(1);

      if (status === 403) {
        expect(
          screen.queryByRole('button', {
            name: /establecer .* como preferido/i,
          }),
        ).toBeNull();
      }
    },
  );

  it('distinguishes successful mutation from failed refresh', async () => {
    const user = userEvent.setup();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockResolvedValueOnce(listResponse())
      .mockRejectedValueOnce(
        new Error('No fue posible actualizar la lista'),
      );

    renderComponent();

    await screen.findByText('Hospital San Jose');

    const dialog = await openConfirmation(user);

    await user.click(
      dialog.getByRole('button', {
        name: 'Establecer preferido',
      }),
    );

    expect(
      await screen.findByText(
        /servidor confirmó el cambio/i,
      ),
    ).toBeTruthy();

    expect(
      await screen.findByRole('alert'),
    ).toBeTruthy();

    expect(
      screen.queryByText('Hospital Central'),
    ).toBeNull();

    expect(setPreferredHospital)
      .toHaveBeenCalledTimes(1);
  });

  it('ignores stale responses after changing doctors', async () => {
    const previous =
      deferred<HealthcareAffiliationListResponse>();

    vi.mocked(listDoctorHospitalAffiliations)
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(listResponse([]));

    const { rerender } = renderComponent();

    rerender(
      <DoctorHospitalAffiliations
        doctorId="doctor-2"
        doctorIsActive={true}
        role="ADMIN"
      />,
    );

    await screen.findByText(
      'Sin afiliaciones para mostrar',
    );

    await act(async () => {
      previous.resolve(listResponse());
    });

    expect(
      screen.queryByText('Hospital Central'),
    ).toBeNull();
  });
});
