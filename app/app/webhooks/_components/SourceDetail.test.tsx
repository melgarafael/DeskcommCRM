import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceDetail } from "./SourceDetail";
import type { WebhookSourceRow } from "@/hooks/webhooks/useWebhookSources";

vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useUpdateWebhookSource: () => ({ isPending: false }),
  useDeleteWebhookSource: () => ({ isPending: false }),
  useWebhookSourceEvents: () => ({ data: { data: [] }, refetch: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

const FONTE: WebhookSourceRow = {
  id: "src-1",
  organization_id: "org-1",
  name: "Landing page",
  path_token: "tok-abc",
  is_active: true,
  authorize_ai_on_capture: false,
  update_existing_lead_on_capture: false,
  reuse_open_lead_on_capture: false,
  kind: "lead_capture",
  last_received_at: null,
  default_pipeline_id: "p-1",
  default_stage_id: "s-1",
  redirect_to: null,
  field_map: {},
  form_fields: [],
  has_secret: false,
  meta_page_id: null,
  meta_lead_retrieval: false,
  has_meta_page_token: false,
  created_at: "2026-09-30T10:00:00Z",
  updated_at: "2026-09-30T10:00:00Z",
  last_change_actor_kind: null,
  last_change_at: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("the capture source test lead", () => {
  it("opens the specific lead returned from the test submission", async () => {
    const leadId = "f17036b7-1893-4732-9f66-71e899f65ef6";
    const submit = vi.fn().mockResolvedValue(Response.json({ data: { lead_id: leadId } }));
    vi.stubGlobal("fetch", submit);
    render(<SourceDetail source={FONTE} open onOpenChange={() => {}} />);

    await userEvent.click(screen.getByRole("button", { name: "Enviar lead de teste" }));

    expect((await screen.findByRole("link", { name: "Ver no Kanban" })).getAttribute("href"))
      .toBe(`/app/leads/${leadId}`);
    expect(submit).toHaveBeenCalledWith(
      "/api/v1/webhooks/in/tok-abc",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
