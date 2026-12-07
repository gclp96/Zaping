"use client";

import { Check, ChevronDown, MapPin } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useBranchContext } from "./BranchContextProvider";

export default function BranchSelector() {
  const { state, refresh, select } = useBranchContext();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const label = state.status === "ready" ? state.selected.name
    : state.status === "loading" ? "Verificando..."
    : state.status === "unassigned" ? "Sin asignación"
    : "Sin verificar";
  const permission = state.status === "ready"
    ? (state.selected.canOperate ? "Consulta y operación" : "Solo consulta")
    : null;

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div
      ref={containerRef}
      className="min-w-0 sm:relative"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={"Sucursal activa: " + label + (permission ? ", " + permission : "")}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="Contexto informativo; los módulos existentes aún no filtran datos por sucursal"
        className="inline-flex min-h-10 max-w-36 items-center gap-2 rounded-ui-md border border-border bg-surface px-2 text-left text-text hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:max-w-44"
        onClick={() => {
          if (open) setOpen(false);
          else {
            refresh();
            setOpen(true);
          }
        }}
      >
        <MapPin aria-hidden="true" size={16} className="shrink-0 text-primary" />
        <span className="min-w-0">
          <span className="block text-[11px] leading-tight text-text-muted">Sucursal · sin filtro</span>
          <span className="block truncate text-xs font-semibold sm:text-sm">{label}</span>
          {permission ? <span className="block truncate text-[10px] leading-tight text-text-secondary">{permission}</span> : null}
        </span>
        <ChevronDown aria-hidden="true" size={14} className="shrink-0" />
      </button>
      {open ? (
        <div id={panelId} role="region" aria-label="Sucursales disponibles"
          className="absolute inset-x-3 top-full z-[var(--z-popover)] mt-2 max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-ui-lg border border-border bg-surface p-2 text-text shadow-lg sm:left-auto sm:right-0 sm:w-72 sm:max-w-[calc(100vw-2rem)]">
          <p className="px-2 py-1 text-xs font-semibold text-text-secondary">Sucursales disponibles</p>
          {state.status === "loading" ? <p role="status" className="p-2 text-sm">Verificando permisos...</p> : null}
          {state.status === "error" ? (
            <div className="space-y-2 p-2 text-sm">
              <p role="alert">No se pudo verificar el contexto de sucursal.</p>
              <button type="button" className="rounded-ui-md border border-border px-3 py-2 focus-visible:ring-2 focus-visible:ring-focus-ring" onClick={() => refresh()}>Reintentar permisos</button>
            </div>
          ) : null}
          {state.status === "unassigned" ? <p className="p-2 text-sm">Sin sucursal asignada. Solicita la configuración a tu administrador.</p> : null}
          {state.status === "ready" ? [...state.access.grants]
            .sort((a, b) => {
              const primary = state.access.primaryBranchId;
              return Number(b.branchId === primary) - Number(a.branchId === primary) || a.name.localeCompare(b.name, "es");
            })
            .map((grant) => (
              <button key={grant.branchId} type="button" aria-pressed={grant.branchId === state.selected.branchId}
                className="flex min-h-12 w-full items-center gap-2 rounded-ui-md px-2 py-2 text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                onClick={() => { if (select(grant.branchId)) close(); }}>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-semibold">{grant.name}{grant.branchId === state.access.primaryBranchId ? " · Principal" : ""}</span>
                  <span className="block text-xs text-text-secondary">{grant.canOperate ? "Consulta y operación" : "Solo consulta"}</span>
                </span>
                {grant.branchId === state.selected.branchId ? <Check aria-hidden="true" size={16} className="shrink-0 text-primary" /> : null}
              </button>
            )) : null}
          <p className="mt-1 border-t border-border px-2 py-2 text-xs text-text-secondary">Contexto informativo. Los módulos existentes aún no filtran datos por sucursal.</p>
        </div>
      ) : null}
    </div>
  );
}
