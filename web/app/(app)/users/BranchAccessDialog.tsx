"use client";

import { useEffect, useState } from "react";
import Button from "@/app/components/ui/Button";
import Loading from "@/app/components/ui/Loading";
import Modal from "@/app/components/ui/Modal";
import { api } from "@/services/api";
import { notifyBranchAccessChanged } from "@/app/branch-context/branch-context.storage";
import { getApiErrorMessage } from "@/services/errors";
import BranchAccessFields from "./BranchAccessFields";
import type { BranchAccessPayload, BranchOption, User } from "./types";
import { getUserFullName } from "./user-display";

export default function BranchAccessDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [value, setValue] = useState<BranchAccessPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<BranchOption[]>("/organization"),
      api.get<BranchAccessPayload>("/users/" + user.id + "/branch-access"),
    ]).then(([organization, access]) => {
      if (!active) return;
      setBranches(organization.data);
      setValue({
        version: access.data.version,
        primaryBranchId: access.data.primaryBranchId,
        grants: access.data.grants.map(({ branchId, canRead, canOperate }) => ({ branchId, canRead, canOperate })),
      });
      setError("");
    }).catch((cause: unknown) => {
      if (active) setError(getApiErrorMessage(cause, "No fue posible cargar los permisos."));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [user.id, reload]);

  function refresh() {
    setValue(null);
    setLoading(true);
    setError("");
    setReload((old) => old + 1);
  }

  async function save() {
    if (!value || loading || saving) return;
    setSaving(true);
    setError("");
    try {
      await api.patch("/users/" + user.id + "/branch-access", value);
      notifyBranchAccessChanged({ companyId: user.companyId, userId: user.id });
      onClose();
    } catch (cause: unknown) {
      setError(getApiErrorMessage(cause, "No fue posible guardar los permisos."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen title={"Permisos multisucursal · " + getUserFullName(user)} onClose={onClose} dismissible={!saving}>
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {loading ? <Loading message="Cargando permisos..." /> : value ? (
          <BranchAccessFields branches={branches} value={value} onChange={setValue} disabled={saving} />
        ) : null}
        {error ? <div role="alert" className="space-y-2 text-sm text-red-700">
          <p>{error}</p>
          <Button type="button" variant="outline" disabled={saving} onClick={refresh}>Volver a cargar (descarta cambios)</Button>
        </div> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancelar</Button>
          <Button type="submit" loading={saving} disabled={!value || loading || saving}>Guardar permisos</Button>
        </div>
      </form>
    </Modal>
  );
}
