'use client';

import { useEffect, useState } from 'react';
import Button from '@/app/components/ui/Button';
import Input from '@/app/components/ui/Input';
import Loading from '@/app/components/ui/Loading';
import Section from '@/app/components/ui/layout/Section';
import { api } from '@/services/api';
import { getApiErrorMessage } from '@/services/errors';

type Unit = { id: string; code: string; name: string };
type Warehouse = Unit & { locations: Unit[] };
type Branch = Unit & { warehouses: Warehouse[] };

type Editor = {
  path: string;
  title: string;
  unit?: Unit;
};

export default function OrganizationSettings() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    api.get<Branch[]>('/organization')
      .then(({ data }) => {
        if (active) {
          setBranches(data);
          setError('');
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(getApiErrorMessage(cause, 'No fue posible cargar las sucursales.'));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [reload]);

  function open(next: Editor) {
    setEditor(next);
    setName(next.unit?.name ?? '');
    setCode(next.unit?.code ?? '');
    setError('');
    setSuccess('');
  }

  async function save() {
    if (!editor || saving || !name.trim() || (!editor.unit && !code.trim())) return;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      if (editor.unit) {
        await api.patch(editor.path, { name: name.trim() });
      } else {
        await api.post(editor.path, {
          code: code.trim().toUpperCase(),
          name: name.trim(),
        });
      }
      setEditor(null);
      setSuccess('Configuración guardada.');
      setLoading(true);
      setReload((value) => value + 1);
    } catch (cause: unknown) {
      setError(getApiErrorMessage(cause, 'No fue posible guardar la configuración.'));
    } finally {
      setSaving(false);
    }
  }

  const disabled = loading || saving;

  return (
    <Section
      title="Sucursales y almacenes"
      description="Organiza tus almacenes y ubicaciones sin modificar las existencias."
      action={
        <Button
          type="button"
          disabled={disabled}
          onClick={() => open({ path: '/organization/branches', title: 'Nueva sucursal' })}
        >
          Nueva sucursal
        </Button>
      }
    >
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      {success ? <p role="status" className="text-sm text-green-700">{success}</p> : null}
      {editor ? (
        <form
          className="max-w-2xl space-y-3 rounded-lg border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h3 className="font-semibold text-text">{editor.title}</h3>
          <Input
            label="Código"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={saving || Boolean(editor.unit)}
            required
            maxLength={32}
            helperText="Letras, números, guion y guion bajo. El código no cambia después del alta."
          />
          <Input
            label="Nombre"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            disabled={saving}
            maxLength={100}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={saving} disabled={!name.trim() || !code.trim()}>
              Guardar
            </Button>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setEditor(null)}>
              Cancelar
            </Button>
          </div>
        </form>
      ) : null}
      {loading ? (
        <Loading message="Cargando sucursales..." />
      ) : (
        <>
          {branches.length === 0 ? (
            <p className="text-sm text-text-muted">No hay sucursales registradas.</p>
          ) : null}
          {branches.map((branch) => (
            <article key={branch.id} className="space-y-4 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-text">{branch.name}</h3>
                  <p className="text-sm text-text-muted">{branch.code}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/branches/' + branch.id, title: 'Editar sucursal: ' + branch.name, unit: branch })}>Editar sucursal</Button>
                  <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/branches/' + branch.id + '/warehouses', title: 'Nuevo almacén en ' + branch.name })}>Nuevo almacén</Button>
                </div>
              </div>
              {branch.warehouses.map((warehouse) => (
                <div key={warehouse.id} className="space-y-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="font-medium text-text">{warehouse.name}</h4>
                      <p className="text-sm text-text-muted">{warehouse.code} · {warehouse.locations.length} ubicaciones</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/warehouses/' + warehouse.id, title: 'Editar almacén: ' + warehouse.name, unit: warehouse })}>Editar almacén</Button>
                      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/warehouses/' + warehouse.id + '/locations', title: 'Nueva ubicación en ' + warehouse.name })}>Nueva ubicación</Button>
                    </div>
                  </div>
                  {warehouse.locations.length ? (
                    <ul className="divide-y">
                      {warehouse.locations.map((location) => (
                        <li key={location.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                          <span>{location.code} · {location.name}</span>
                          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/locations/' + location.id, title: 'Editar ubicación: ' + location.name, unit: location })}>Editar ubicación</Button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-text-muted">Sin ubicaciones internas. Su configuración es opcional.</p>
                  )}
                </div>
              ))}
            </article>
          ))}
        </>
      )}
    </Section>
  );
}
