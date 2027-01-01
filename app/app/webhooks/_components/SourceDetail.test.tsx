import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceDetail } from "./SourceDetail";
import type { WebhookSourceRow } from "@/hooks/webhooks/useWebhookSources";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useUpdateWebhookSource: () => ({ isPending: false, mutateAsync: save }),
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

it("keeps later edits when a question save finishes and lets the operator save them next", async () => {
  const user = userEvent.setup();
  const field = { label: "Plano", key: "plano", type: "text" as const, required: false };
  const source = { ...FONTE, form_fields: [field] };
  const pending = Promise.withResolvers<{ data: WebhookSourceRow }>();
  save.mockReturnValueOnce(pending.promise);
  render(<SourceDetail source={source} open onOpenChange={() => {}} />);

  const label = screen.getByLabelText("Pergunta exibida");
  const button = screen.getByRole("button", { name: "Salvar perguntas" });
  await user.type(label, " escolhido");
  await user.click(button);
  const sent = { ...field, label: "Plano escolhido" };
  expect(save).toHaveBeenCalledWith({ id: source.id, form_fields: [sent] });
  await user.type(label, "?");
  await act(async () => pending.resolve({ data: { ...source, form_fields: [sent] } }));

  expect(label).toHaveValue("Plano escolhido?");
  expect(button).toBeEnabled();
  const draft = { ...field, label: "Plano escolhido?" };
  save.mockResolvedValueOnce({ data: { ...source, form_fields: [draft] } });
  await user.click(button);
  expect(save).toHaveBeenLastCalledWith({ id: source.id, form_fields: [draft] });
  expect(button).toBeDisabled();
});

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
