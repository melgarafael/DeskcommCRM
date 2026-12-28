import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type { AlertItem as AlertItemType } from "@/app/api/v1/admin/dashboard/kpis/route";
import { AlertsBanner } from "./AlertsBanner";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (key: string) => key }));

it("lets the operator open every alert returned by the dashboard", async () => {
  const user = userEvent.setup();
  const alerts = Array.from({ length: 20 }, (_, i): AlertItemType => {
    const tenantId = `synthetic-${i + 1}`;
    return {
      id: `alert-${tenantId}`,
      tenant_id: tenantId,
      tenant_name: `Example tenant ${i + 1}`,
      severity: i < 5 ? "critical" : "warning",
      kind: "tenant_pending_overflow",
      message: "Pending conversations",
      link: `/admin/tenants/${tenantId}/health`,
      created_at: "2026-12-26T10:00:00Z",
    };
  });
  render(<AlertsBanner alerts={alerts} />);

  expect(screen.getByText("20 alertas")).toBeInTheDocument();
  const items = screen.getAllByRole("button");
  expect(items).toHaveLength(20);
  for (const [i, alert] of alerts.entries()) {
    expect(within(items[i]!).getByText(alert.tenant_name)).toBeInTheDocument();
  }

  for (const i of [10, 19]) {
    await user.click(items[i]!);
    expect(push).toHaveBeenLastCalledWith(alerts[i]!.link);
  }
});
