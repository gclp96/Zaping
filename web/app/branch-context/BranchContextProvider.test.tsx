import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import BranchContextProvider, { useBranchContext } from "./BranchContextProvider";
import { branchPreferenceKey, notifyBranchAccessChanged } from "./branch-context.storage";
import type { BranchAccessContext, BranchIdentity, BranchGrant } from "./branch-context.types";

vi.mock("@/services/api", () => ({ api: { get: vi.fn() } }));

const hmo: BranchGrant = { branchId: "hmo", name: "Hermosillo", code: "PRINCIPAL", canRead: true, canOperate: true };
const nog: BranchGrant = { branchId: "nog", name: "Nogales", code: "NOG", canRead: true, canOperate: false };
const foreign: BranchGrant = { branchId: "demo", name: "Demo", code: "PRINCIPAL", canRead: true, canOperate: true };
const access: BranchAccessContext = { primaryBranchId: hmo.branchId, version: 1, grants: [hmo, nog] };
const identity = { companyId: "insap", userId: "warehouse" };
const second = { companyId: "demo", userId: "other" };
const key = branchPreferenceKey(identity);

function mockAccess(data: BranchAccessContext) {
  vi.mocked(api.get).mockResolvedValue({ data } as never);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function Consumer() {
  const { state, refresh, select } = useBranchContext();
  return (
    <>
      <p data-testid="context">{state.status === "ready" ? state.selected.name + ":" + state.selected.canOperate : state.status}</p>
      <button type="button" onClick={() => select(nog.branchId)}>Select Nogales</button>
      <button type="button" onClick={() => select("mty")}>Select ungranted</button>
      <button type="button" onClick={() => refresh()}>Refresh</button>
    </>
  );
}

function view(who: BranchIdentity = identity, token = "qa-token") {
  return <BranchContextProvider {...who} sessionToken={token}><Consumer /></BranchContextProvider>;
}

async function expectContext(value: string) {
  await waitFor(() => expect(screen.getByTestId("context").textContent).toBe(value));
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem("token", "qa-token");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("BranchContextProvider", () => {
  it("initializes the primary and persists only a valid selected branch", async () => {
    mockAccess(access);
    const user = userEvent.setup();
    const rendered = render(view());
    await expectContext("Hermosillo:true");
    expect(api.get).toHaveBeenCalledWith("/branch-access/me", { signal: expect.any(AbortSignal) });
    await user.click(screen.getByText("Select Nogales"));
    await expectContext("Nogales:false");
    expect(localStorage.getItem(key)).toBe(nog.branchId);
    await user.click(screen.getByText("Select ungranted"));
    await expectContext("Nogales:false");
    rendered.unmount();
    render(view());
    await expectContext("Nogales:false");
    expect(localStorage.getItem(key)).toBe(nog.branchId);
  });

  it("rejects an injected local preference and never chooses an arbitrary branch", async () => {
    localStorage.setItem(key, "mty");
    mockAccess(access);
    render(view());
    await expectContext("Hermosillo:true");
    expect(localStorage.getItem(key)).toBe(hmo.branchId);
    mockAccess({ primaryBranchId: null, version: 2, grants: [nog] });
    await userEvent.click(screen.getByText("Refresh"));
    await expectContext("unassigned");
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("revalidates on focus and falls back to the newly authorized primary", async () => {
    mockAccess(access);
    localStorage.setItem(key, nog.branchId);
    render(view());
    await expectContext("Nogales:false");
    mockAccess({ primaryBranchId: hmo.branchId, version: 2, grants: [hmo] });
    act(() => window.dispatchEvent(new Event("focus")));
    await expectContext("Hermosillo:true");
    expect(localStorage.getItem(key)).toBe(hmo.branchId);
    mockAccess({ primaryBranchId: hmo.branchId, version: 3, grants: [{ ...hmo, canOperate: false }] });
    act(() => notifyBranchAccessChanged(identity));
    await expectContext("Hermosillo:false");
  });

  it("does not show stale grants after an error and supports retry", async () => {
    mockAccess(access);
    render(view());
    await expectContext("Hermosillo:true");
    vi.mocked(api.get).mockRejectedValueOnce(new Error("network"));
    await userEvent.click(screen.getByText("Refresh"));
    await expectContext("error");
    await userEvent.click(screen.getByText("Select Nogales"));
    await expectContext("error");
    mockAccess(access);
    await userEvent.click(screen.getByText("Refresh"));
    await expectContext("Hermosillo:true");
  });

  it("deduplicates overlapping refreshes but replaces a pending request after own access changes", async () => {
    const old = deferred<{ data: BranchAccessContext }>();
    vi.mocked(api.get).mockReturnValueOnce(old.promise as never);
    render(view());
    act(() => window.dispatchEvent(new Event("focus")));
    expect(api.get).toHaveBeenCalledTimes(1);
    act(() => notifyBranchAccessChanged(second));
    expect(api.get).toHaveBeenCalledTimes(1);
    mockAccess({ primaryBranchId: hmo.branchId, version: 2, grants: [hmo] });
    act(() => notifyBranchAccessChanged(identity));
    await expectContext("Hermosillo:true");
    expect(api.get).toHaveBeenCalledTimes(2);
    await act(async () => { old.resolve({ data: access }); await old.promise; });
    await userEvent.click(screen.getByText("Select Nogales"));
    await expectContext("Hermosillo:true");
  });

  it("isolates user and company preferences and ignores an old identity response", async () => {
    localStorage.setItem(key, nog.branchId);
    const old = deferred<{ data: BranchAccessContext }>();
    vi.mocked(api.get).mockReturnValueOnce(old.promise as never);
    const rendered = render(view());
    localStorage.setItem("token", "second-token");
    mockAccess({ primaryBranchId: foreign.branchId, version: 0, grants: [foreign] });
    rendered.rerender(view(second, "second-token"));
    await expectContext("Demo:true");
    await act(async () => { old.resolve({ data: access }); await old.promise; });
    await expectContext("Demo:true");
    expect(localStorage.getItem(key)).toBe(nog.branchId);
    expect(localStorage.getItem(branchPreferenceKey(second))).toBe(foreign.branchId);
  });

  it("invalidates the current context on a different stored session", async () => {
    mockAccess(access);
    render(view());
    await expectContext("Hermosillo:true");
    localStorage.setItem("token", "new-token");
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "token" })));
    await expectContext("error");
    await userEvent.click(screen.getByText("Refresh"));
    expect(api.get).toHaveBeenCalledTimes(1);
    await expectContext("error");
  });

  it("retains the in-memory selection when preference writes fail", async () => {
    mockAccess(access);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    render(view());
    await expectContext("Hermosillo:true");
    await userEvent.click(screen.getByText("Select Nogales"));
    await expectContext("Nogales:false");
    act(() => window.dispatchEvent(new Event("focus")));
    await expectContext("Nogales:false");
  });
});
