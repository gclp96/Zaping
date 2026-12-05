'use client';

import { useEffect, useState } from 'react';
import Button from '@/app/components/ui/Button';
import Input from '@/app/components/ui/Input';
import Modal from '@/app/components/ui/Modal';
import Card from '@/app/components/ui/Card';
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
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editorError, setEditorError] = useState('');

  function toggle(id: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function closeEditor() {
    if (saving) return;
    setEditor(null);
    setEditorError('');
  }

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
    setEditorError('');
    setError('');
    setSuccess('');
  }

  async function save() {
    if (!editor || saving || !name.trim() || (!editor.unit && !code.trim())) return;
    setSaving(true);
    setEditorError('');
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
      setEditorError(getApiErrorMessage(cause, 'No fue posible guardar la configuración.'));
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
      <Modal
        isOpen={editor !== null}
        title={editor?.title ?? 'Configuración organizacional'}
        onClose={closeEditor}
        dismissible={!saving}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input
            label="Código"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={saving || Boolean(editor?.unit)}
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
          {editorError ? <p role="alert" className="text-sm text-red-700">{editorError}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={closeEditor}>Cancelar</Button>
            <Button type="submit" loading={saving} disabled={!name.trim() || !code.trim()}>
              {editor?.unit ? 'Guardar cambios' : 'Guardar'}
            </Button>
          </div>
        </form>
      </Modal>
      {loading && branches.length === 0 ? (
        <Loading message="Cargando sucursales..." />
      ) : (
        <>
          {branches.length === 0 ? (
            <p className="text-sm text-text-muted">No hay sucursales registradas.</p>
          ) : null}
          {branches.map((branch) => (
            <Card key={branch.id} className="space-y-4 border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-text">{branch.name}</h3>
                  <p className="text-sm text-text-muted">{branch.code} · {branch.warehouses.length} almacenes</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" aria-expanded={!collapsed.has(branch.id)} aria-controls={'branch-' + branch.id} aria-label={(collapsed.has(branch.id) ? 'Expandir ' : 'Contraer ') + branch.name} onClick={() => toggle(branch.id)}>{collapsed.has(branch.id) ? 'Expandir' : 'Contraer'}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/branches/' + branch.id, title: 'Editar sucursal: ' + branch.name, unit: branch })}>Editar sucursal</Button>
                  <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/branches/' + branch.id + '/warehouses', title: 'Nuevo almacén en ' + branch.name })}>Nuevo almacén</Button>
                </div>
              </div>
              <div id={'branch-' + branch.id} hidden={collapsed.has(branch.id)} className="space-y-3">
              {branch.warehouses.map((warehouse) => (
                <div key={warehouse.id} className="space-y-2 rounded-lg border border-border bg-surface-subtle p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="font-medium text-text">{warehouse.name}</h4>
                      <p className="text-sm text-text-muted">{warehouse.code} · {warehouse.locations.length} ubicaciones</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" aria-expanded={!collapsed.has(warehouse.id)} aria-controls={'warehouse-' + warehouse.id} aria-label={(collapsed.has(warehouse.id) ? 'Expandir ' : 'Contraer ') + warehouse.name + ' en ' + branch.name} onClick={() => toggle(warehouse.id)}>{collapsed.has(warehouse.id) ? 'Expandir' : 'Contraer'}</Button>
                      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/warehouses/' + warehouse.id, title: 'Editar almacén: ' + warehouse.name, unit: warehouse })}>Editar almacén</Button>
                      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => open({ path: '/organization/warehouses/' + warehouse.id + '/locations', title: 'Nueva ubicación en ' + warehouse.name })}>Nueva ubicación</Button>
                    </div>
                  </div>
                  <div id={'warehouse-' + warehouse.id} hidden={collapsed.has(warehouse.id)}>
                  {warehouse.locations.length ? (
                    <ul className="divide-y divide-border">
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
                </div>
              ))}
              </div>
            </Card>
          ))}
        </>
      )}
    </Section>
  );
}
