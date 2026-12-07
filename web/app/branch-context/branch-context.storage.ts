import type { BranchIdentity } from "./branch-context.types";

export const OWN_BRANCH_ACCESS_CHANGED = "zaping:own-branch-access-changed";

export function branchPreferenceKey({ companyId, userId }: BranchIdentity) {
  return "zaping.branch-context." + JSON.stringify([companyId, userId]);
}

export function readBranchPreference(identity: BranchIdentity): string | null {
  try {
    return window.localStorage.getItem(branchPreferenceKey(identity));
  } catch {
    return null;
  }
}

export function writeBranchPreference(identity: BranchIdentity, branchId: string | null) {
  try {
    const key = branchPreferenceKey(identity);
    if (branchId === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, branchId);
  } catch {
    // The active in-memory selection remains usable if preferences are unavailable.
  }
}

export function notifyBranchAccessChanged(identity: BranchIdentity) {
  window.dispatchEvent(new CustomEvent(OWN_BRANCH_ACCESS_CHANGED, { detail: identity }));
}
