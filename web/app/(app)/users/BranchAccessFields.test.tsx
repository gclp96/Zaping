import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import BranchAccessFields from "./BranchAccessFields";
import type { BranchAccessPayload } from "./types";

function Harness() {
  const [value, setValue] = useState<BranchAccessPayload>({
    version: 0,
    primaryBranchId: "hmo",
    grants: [{ branchId: "hmo", canRead: true, canOperate: true }],
  });
  return (
    <BranchAccessFields
      branches={[
        { id: "hmo", code: "PRINCIPAL", name: "Hermosillo" },
        { id: "nog", code: "NOG", name: "Nogales" },
      ]}
      value={value}
      onChange={setValue}
    />
  );
}

describe("BranchAccessFields", () => {
  afterEach(cleanup);
  it("requires read access before operation and preserves primary consultation", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const read = screen.getByRole("checkbox", { name: "Consulta Nogales" }) as HTMLInputElement;
    const operate = screen.getByRole("checkbox", { name: "Operación Nogales" }) as HTMLInputElement;
    expect(operate.disabled).toBe(true);
    await user.click(read);
    expect(operate.disabled).toBe(false);
    await user.click(operate);
    expect(operate.checked).toBe(true);
    await user.click(read);
    expect(operate.checked).toBe(false);
    expect(operate.disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Consulta Hermosillo" }) as HTMLInputElement).disabled).toBe(true);
    await user.selectOptions(screen.getByRole("combobox", { name: "Sucursal principal" }), "nog");
    expect(read.checked).toBe(true);
    expect(read.disabled).toBe(true);
  });
});
