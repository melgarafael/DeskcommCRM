/**
 * A condição "Checklist do card concluído" (#4717 item 5) aparece em TODO
 * gatilho de negócio — medido no editor real.
 *
 * O filtro usava a lista legada do trigger do banco (won/lost/reopened/assigned)
 * e deixava de fora etapa parada, silêncio, data e edição: justamente os que
 * reavaliam o card. "Checklist concluído → mover etapa" não se montava na tela.
 *
 * A sonda: uma regra salva com a condição abre no seletor curado (o rótulo) quando
 * o gatilho a oferece, e cai na caixa de texto avançada quando não oferece.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async () => ({ data: [] })),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
  },
}));
vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useCreateAutomationRule: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useUpdateAutomationRule: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useWebhookSources: () => ({ data: { data: [] } }),
  usePipelines: () => ({ data: { data: [] } }),
  usePipelineStages: () => ({ data: undefined }),
}));

import { RuleEditor } from "@/app/app/webhooks/_components/RuleEditor";
import type { AutomationRuleRow } from "@/hooks/webhooks/useAutomationRules";
import { CAMPO_DO_CHECKLIST_CONCLUIDO } from "@/lib/automation/conditions";

function regra(trigger_event: string): AutomationRuleRow {
  return {
    id: "regra-1",
    organization_id: "org-1",
    name: "Checklist concluído",
    trigger_event,
    conditions: [{ field: CAMPO_DO_CHECKLIST_CONCLUIDO, op: "eq", value: "sim" }],
    actions: [{ type: "add_tag", config: { tags: ["pronto"] } }],
    trigger_config: {},
    is_active: true,
    last_run_at: null,
    run_count: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    last_change_actor_kind: null,
    last_change_at: null,
  } as AutomationRuleRow;
}

function abrir(trigger: string) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <RuleEditor open onOpenChange={vi.fn()} rule={regra(trigger)} />
    </QueryClientProvider>,
  );
}

describe("condição do checklist nos gatilhos de negócio (#4717 item 5)", () => {
  it.each(["lead.stage_stale", "lead.updated", "lead.silent_for", "lead.won"])(
    "⭐ %s oferece a condição na lista curada",
    (trigger) => {
      abrir(trigger);
      expect(screen.getAllByText("Checklist do card concluído").length).toBeGreaterThan(0);
      expect(screen.queryByDisplayValue(CAMPO_DO_CHECKLIST_CONCLUIDO)).toBeNull();
    },
  );

  it("gatilho de contato NÃO oferece (a regra nunca dispararia)", () => {
    abrir("contact.tag_added");
    expect(screen.queryByText("Checklist do card concluído")).toBeNull();
    expect(screen.getByDisplayValue(CAMPO_DO_CHECKLIST_CONCLUIDO)).toBeTruthy();
  });
});
