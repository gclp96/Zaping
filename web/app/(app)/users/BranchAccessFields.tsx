"use client";

import Select from "@/app/components/ui/Select";
import type { BranchAccessPayload, BranchOption } from "./types";

type Props = {
  branches: BranchOption[];
  value: BranchAccessPayload;
  onChange: (value: BranchAccessPayload) => void;
  disabled?: boolean;
};

export default function BranchAccessFields({ branches, value, onChange, disabled }: Props) {
  function selectPrimary(id: string) {
    if (!id) {
      onChange({ ...value, primaryBranchId: null, grants: [] });
      return;
    }
    const grants = value.grants.some((grant) => grant.branchId === id)
      ? value.grants
      : [...value.grants, { branchId: id, canRead: true as const, canOperate: false }];
    onChange({ ...value, primaryBranchId: id, grants });
  }

  function changeGrant(branchId: string, read: boolean, operate: boolean) {
    const grants = value.grants.filter((grant) => grant.branchId !== branchId);
    if (read) grants.push({ branchId, canRead: true, canOperate: operate });
    onChange({ ...value, grants });
  }

  return (
    <div className="space-y-4">
      <Select
        label="Sucursal principal"
        value={value.primaryBranchId ?? ""}
        placeholder="Sin configuración"
        options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
        disabled={disabled}
        onChange={(event) => selectPrimary(event.target.value)}
      />
      <p className="text-sm text-text-muted">
        Operar requiere consulta y no sustituye el rol. Elige una sucursal principal
        para configurar el alcance. Sin configuración, no se conceden accesos.
        Los permisos todavía no filtran las existencias del inventario actual.
      </p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-surface-subtle text-text-muted">
            <tr>
              <th scope="col" className="p-3">Sucursal</th>
              <th scope="col" className="p-3 text-center">Consulta</th>
              <th scope="col" className="p-3 text-center">Operación</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {branches.map((branch) => {
              const grant = value.grants.find((entry) => entry.branchId === branch.id);
              return (
                <tr key={branch.id}>
                  <th scope="row" className="p-3 font-medium">
                    {branch.name}
                    <span className="block text-xs font-normal text-text-muted">{branch.code}</span>
                  </th>
                  <td className="p-3 text-center">
                    <input
                      type="checkbox"
                      aria-label={"Consulta " + branch.name}
                      checked={Boolean(grant)}
                      disabled={disabled || !value.primaryBranchId || value.primaryBranchId === branch.id}
                      onChange={(event) => changeGrant(branch.id, event.target.checked, false)}
                    />
                  </td>
                  <td className="p-3 text-center">
                    <input
                      type="checkbox"
                      aria-label={"Operación " + branch.name}
                      checked={Boolean(grant?.canOperate)}
                      disabled={disabled || !grant}
                      onChange={(event) => changeGrant(branch.id, true, event.target.checked)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {branches.length === 0 ? <p className="p-3 text-sm text-text-muted">No hay sucursales configuradas.</p> : null}
      </div>
    </div>
  );
}
