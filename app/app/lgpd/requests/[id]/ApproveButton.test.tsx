import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useApproveLgpdRequest", () => ({
  useApproveLgpdRequest: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { ApproveButton } from "./ApproveButton";

describe("ApproveButton: onde o operador aprova ou reprocessa", () => {
  it.each([
    ["received", "data_request", "Aprovar export"],
    ["received", "redact", "Aprovar anonimização"],
    ["pending_review", "redact", "Aprovar anonimização"],
    ["pending_review", "store_redact", "Aprovar anonimização (tenant)"],
  ] as const)("%s / %s: mostra o botão", (status, tipo, rotulo) => {
    render(<ApproveButton requestId="p1" requestType={tipo} status={status} />);
    expect(screen.getByRole("button", { name: rotulo })).toBeTruthy();
  });

  it.each([
    ["pending_review", "data_request"],
    ["completed", "redact"],
    ["failed", "store_redact"],
    ["processing", "redact"],
  ] as const)("%s / %s: sem botão", (status, tipo) => {
    const { container } = render(<ApproveButton requestId="p1" requestType={tipo} status={status} />);
    expect(container.querySelector("button")).toBeNull();
  });
});
