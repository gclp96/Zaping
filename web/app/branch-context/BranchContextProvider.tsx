"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getStoredAuthToken, AUTH_TOKEN_STORAGE_KEY } from "@/app/auth-session";
import { api } from "@/services/api";
import type { BranchAccessContext, BranchContextState, BranchIdentity } from "./branch-context.types";
import { OWN_BRANCH_ACCESS_CHANGED, readBranchPreference, writeBranchPreference } from "./branch-context.storage";

type BranchContextValue = {
  state: BranchContextState;
  refresh: (force?: boolean) => void;
  select: (branchId: string) => boolean;
};

const BranchContext = createContext<BranchContextValue | null>(null);

export function useBranchContext() {
  const context = useContext(BranchContext);
  if (!context) throw new Error("BranchContextProvider is required");
  return context;
}

type ProviderProps = BranchIdentity & {
  sessionToken: string | null;
  children: ReactNode;
};

// The keyed inner provider is discarded on an identity change.
export default function BranchContextProvider(props: ProviderProps) {
  return <ScopedBranchContext key={JSON.stringify([props.companyId, props.userId])} {...props} />;
}

function ScopedBranchContext({ companyId, userId, sessionToken, children }: ProviderProps) {
  const [state, setState] = useState<BranchContextState>({ status: "loading" });
  const pending = useRef<AbortController | null>(null);
  const preference = useRef<string | null | undefined>(undefined);

  const refresh = useCallback((force = false) => {
    if (!sessionToken || getStoredAuthToken() !== sessionToken) {
      pending.current?.abort();
      pending.current = null;
      setState({ status: "error" });
      return;
    }
    if (pending.current && !force) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const identity = { companyId, userId };
    setState({ status: "loading" });

    const isCurrent = () =>
      pending.current === controller && !controller.signal.aborted;

    void api.get<BranchAccessContext>("/branch-access/me", { signal: controller.signal })
      .then(({ data }) => {
        if (!isCurrent()) return;
        if (getStoredAuthToken() !== sessionToken) {
          setState({ status: "error" });
          return;
        }
        // A readable primary is required, even if storage contains a different grant.
        const grants = data.grants.filter((grant) => grant.canRead === true);
        const primary = grants.find((grant) => grant.branchId === data.primaryBranchId);
        if (!primary) {
          preference.current = null;
          writeBranchPreference(identity, null);
          setState({ status: "unassigned" });
          return;
        }
        const saved = preference.current === undefined
          ? readBranchPreference(identity)
          : preference.current;
        const selected = grants.find((grant) => grant.branchId === saved) ?? primary;
        preference.current = selected.branchId;
        writeBranchPreference(identity, selected.branchId);
        setState({ status: "ready", access: { ...data, grants }, selected });
      })
      .catch(() => {
        if (isCurrent()) setState({ status: "error" });
      })
      .finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  }, [companyId, userId, sessionToken]);

  useEffect(() => {
    // Bootstrap is an external request; pending access must not be shown as verified.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    function onFocus() { refresh(); }
    function onStorage(event: StorageEvent) {
      if (event.key === AUTH_TOKEN_STORAGE_KEY || event.key === null) refresh();
    }
    function onAccessChanged(event: Event) {
      const changed = (event as CustomEvent<BranchIdentity>).detail;
      if (changed?.companyId === companyId && changed.userId === userId) refresh(true);
    }
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onStorage);
    window.addEventListener(OWN_BRANCH_ACCESS_CHANGED, onAccessChanged);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(OWN_BRANCH_ACCESS_CHANGED, onAccessChanged);
    };
  }, [refresh, companyId, userId]);

  function select(branchId: string) {
    if (!sessionToken || getStoredAuthToken() !== sessionToken) {
      refresh();
      return false;
    }
    if (state.status !== "ready" || pending.current) return false;
    const selected = state.access.grants.find((grant) => grant.branchId === branchId && grant.canRead);
    if (!selected) return false;
    preference.current = branchId;
    writeBranchPreference({ companyId, userId }, branchId);
    setState({ ...state, selected });
    return true;
  }

  return <BranchContext.Provider value={{ state, refresh, select }}>{children}</BranchContext.Provider>;
}
