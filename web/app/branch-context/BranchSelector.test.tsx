import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import BranchContextProvider from "./BranchContextProvider";
import BranchSelector from "./BranchSelector";
import type { BranchAccessContext } from "./branch-context.types";

vi.mock("@/services/api", () => ({ api: { get: vi.fn() } }));

const access: BranchAccessContext = {
  primaryBranchId: "hmo",
  version: 1,
  grants: [
    { branchId: "nog", code: "NOG", name: "Nogales", canRead: true, canOperate: false },
    { branchId: "hmo", code: "PRINCIPAL", name: "Hermosillo", canRead: true, canOperate: true },
  ],
};

function show() {
  return render(<BranchContextProvider companyId="insap" userId="warehouse" sessionToken="qa-token"><header><BranchSelector /><button type="button">Outside</button></header></BranchContextProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem("token", "qa-token");
  vi.mocked(api.get).mockResolvedValue({ data: access } as never);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("BranchSelector", () => {
  it("opens by keyboard, shows only granted branches and their permissions, and selects by keyboard", async () => {
    const user = userEvent.setup();
    show();
    const trigger = await screen.findByRole("button", { name: /Sucursal activa: Hermosillo/ });
    trigger.focus();
    await user.keyboard("{Enter}");
    const panel = screen.getByRole("region", { name: "Sucursales disponibles" });
    const main = await within(panel).findByRole("button", { name: /Hermosillo.*Principal.*Consulta y operación/ });
    const secondary = within(panel).getByRole("button", { name: /Nogales.*Solo consulta/ });
    expect(within(panel).getAllByRole("button")).toEqual([main, secondary]);
    expect(main.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).queryByText("Monterrey")).toBeNull();
    expect(within(panel).queryByText("Todas las sucursales")).toBeNull();
    expect(within(panel).getByText(/aún no filtran datos/)).toBeTruthy();
    await user.tab();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(document.activeElement).toBe(secondary);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-label")).toContain("Nogales, Solo consulta");
  });

  it("closes on Escape and outside click, and revalidates on opening", async () => {
    const user = userEvent.setup();
    show();
    const trigger = await screen.findByRole("button", { name: /Sucursal activa: Hermosillo/ });
    await user.click(trigger);
    await screen.findByRole("button", { name: /Nogales.*Solo consulta/ });
    expect(api.get).toHaveBeenCalledTimes(2);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await user.click(trigger);
    await user.click(screen.getByText("Outside"));
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows explicit unassigned state, without an invented branch", async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { primaryBranchId: null, version: 0, grants: [] } } as never);
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Sucursal activa: Sin asignación/ }));
    expect(await screen.findByText(/Solicita la configuración/)).toBeTruthy();
    expect(screen.queryByText("Hermosillo")).toBeNull();
  });

  it("shows unverified error and lets the user recover", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("network"));
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Sucursal activa: Sin verificar/ }));
    const retry = await screen.findByRole("button", { name: "Reintentar permisos" });
    vi.mocked(api.get).mockResolvedValue({ data: access } as never);
    await userEvent.click(retry);
    expect(await screen.findByRole("button", { name: /Nogales.*Solo consulta/ })).toBeTruthy();
  });
});
