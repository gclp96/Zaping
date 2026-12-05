import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import OrganizationSettings from './OrganizationSettings';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock('@/services/api', () => ({ api: apiMock }));

const branches = [{
  id: 'branch-1', code: 'PRINCIPAL', name: 'Hermosillo',
  warehouses: [{
    id: 'warehouse-1', code: 'GENERAL', name: 'Almacén general',
    locations: [{ id: 'location-1', code: 'A01', name: 'Estante A' }],
  }],
}];

describe('OrganizationSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    apiMock.get.mockResolvedValue({ data: branches });
  });
  afterEach(cleanup);

  it('opens the selected location in a modal and saves only the editable name', async () => {
    const user = userEvent.setup();
    apiMock.patch.mockResolvedValue({ data: {} });
    render(<OrganizationSettings />);
    await user.click(await screen.findByRole('button', { name: 'Editar ubicación' }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar ubicación: Estante A' });
    const code = within(dialog).getByLabelText(/^Código\s*\*?$/) as HTMLInputElement;
    expect(code.disabled).toBe(true);
    expect(code.value).toBe('A01');
    const name = within(dialog).getByLabelText(/^Nombre\s*\*?$/);
    await user.clear(name);
    await user.type(name, 'Estante A - Nivel 1');
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledWith('/organization/locations/location-1', { name: 'Estante A - Nivel 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('collapses and expands branches and warehouse locations without mutating data', async () => {
    const user = userEvent.setup();
    render(<OrganizationSettings />);
    await user.click(await screen.findByRole('button', { name: 'Contraer Hermosillo' }));
    expect(screen.queryByRole('button', { name: 'Editar ubicación' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Expandir Hermosillo' }));
    expect(screen.getByRole('button', { name: 'Editar ubicación' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Contraer Almacén general en Hermosillo' }));
    expect(screen.queryByRole('button', { name: 'Editar ubicación' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Expandir Almacén general en Hermosillo' }));
    expect(screen.getByRole('button', { name: 'Editar ubicación' })).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});
