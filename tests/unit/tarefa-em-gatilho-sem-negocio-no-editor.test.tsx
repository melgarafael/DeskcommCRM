/**
 * #7581 — no editor de regras, a tarefa de um gatilho sem negócio nasce com o
 * dono da carteira do contato, na ordem em que a pessoa montar: gatilho antes
 * ou depois da ação. Regra já salva não muda ao abrir nem ao trocar o gatilho.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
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
import { ACTION_LABELS, TRIGGER_LABELS } from "@/app/app/webhooks/_components/labels";
import type { AutomationRuleRow } from "@/hooks/webhooks/useAutomationRules";

const SEM_NEGOCIO = TRIGGER_LABELS["appointment.no_show"];
const COM_NEGOCIO = TRIGGER_LABELS["lead.stage_changed"];
const AVISO = /Este gatilho não traz um negócio/;

function abrir(rule?: AutomationRuleRow) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <RuleEditor open onOpenChange={vi.fn()} rule={rule ?? null} />
    </QueryClientProvider>,
  );
}

const seletorCom = (texto: string) => screen.getAllByRole("combobox").find((c) => c.textContent?.includes(texto));

function escolher(seletor: string, opcao: string) {
  fireEvent.keyDown(seletorCom(seletor)!, { key: "Enter" });
  fireEvent.keyDown(screen.getByRole("option", { name: opcao }), { key: "Enter" });
}

const regraSalva = {
  id: "regra-1",
  organization_id: "org-1",
  name: "Faltou",
  trigger_event: "appointment.no_show",
  conditions: [],
  actions: [
    { type: "create_task", config: { titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "medium" } },
  ],
  trigger_config: {},
  is_active: true,
} as unknown as AutomationRuleRow;

describe("tarefa em gatilho sem negócio, no editor", () => {
  it("gatilho primeiro, ação depois: sugere o dono da carteira", () => {
    abrir();
    escolher("Escolha o gatilho", SEM_NEGOCIO);
    escolher("Adicionar ação", ACTION_LABELS.create_task);
    expect(seletorCom("Dono da carteira do contato")).toBeTruthy();
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("ação primeiro, gatilho depois: também", () => {
    abrir();
    escolher("Adicionar ação", ACTION_LABELS.create_task);
    expect(seletorCom("Dono do negócio")).toBeTruthy();
    escolher("Escolha o gatilho", SEM_NEGOCIO);
    expect(seletorCom("Dono da carteira do contato")).toBeTruthy();
  });

  it("gatilho de negócio segue sugerindo o dono do negócio", () => {
    abrir();
    escolher("Escolha o gatilho", COM_NEGOCIO);
    escolher("Adicionar ação", ACTION_LABELS.create_task);
    expect(seletorCom("Dono do negócio")).toBeTruthy();
  });

  it("regra salva abre como está, com o aviso", () => {
    abrir(regraSalva);
    expect(seletorCom("Dono do negócio")).toBeTruthy();
    expect(screen.getByText(AVISO)).toBeTruthy();
  });

  it("trocar o gatilho de uma regra salva não troca o responsável", () => {
    abrir({ ...regraSalva, trigger_event: "lead.stage_changed" } as AutomationRuleRow);
    expect(screen.queryByText(AVISO)).toBeNull();
    escolher(COM_NEGOCIO, SEM_NEGOCIO);
    expect(seletorCom("Dono do negócio")).toBeTruthy();
    expect(screen.getByText(AVISO)).toBeTruthy();
  });
});
