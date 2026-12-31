import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActivityTab } from "@/app/app/webhooks/_components/ActivityTab";
import type { AutomationRuleRunRow } from "@/hooks/webhooks/useAutomationRules";

/**
 * #6168 — o selo de uma execução `adiado` na aba Atividade.
 *
 * Três esperas chegam como `adiado`, e só uma delas NÃO é de envio:
 *   - a janela do número (`fora_da_janela_de_envio`) — envio;
 *   - a fila do canal (`aguardando_o_canal`, ou o `queued_reason` do transporte,
 *     ver lib/automation/desfecho-do-envio.ts) — envio, e a mais comum numa VPS
 *     recém-instalada sem canal;
 *   - o arquivamento que espera o turno da IA (`turno_em_curso`) — não é envio.
 *
 * O tradutor é identidade: o que se mede é QUAL rótulo a tela escolhe.
 */

const estado = vi.hoisted(() => ({ runs: [] as unknown[] }));

vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useAutomationRuns: () => ({
    data: { data: estado.runs },
    isLoading: false,
    refetch: vi.fn(),
    isRefetching: false,
  }),
  useResendAutomationRun: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useLocaleDeData: () => undefined,
  useTagDeIdioma: () => "pt-BR",
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

afterEach(cleanup);

function adiada(type: string, reason: string): AutomationRuleRunRow {
  return {
    id: "run-1",
    organization_id: "org-1",
    rule_id: "rule-1",
    event_id: null,
    status: "adiado",
    actions_result: [{ type, status: "postponed", detail: { reason } }],
    error: null,
    created_at: new Date().toISOString(),
    automation_rules: { name: "Regra do selo" },
  };
}

describe("aba Atividade: o selo da execução adiada", () => {
  it.each([
    ["a janela do número", "send_whatsapp_message", "fora_da_janela_de_envio"],
    ["a fila do canal", "send_whatsapp_message", "aguardando_o_canal"],
    ["o transporte sem configuração", "send_ai_message", "meta_not_configured"],
  ])("%s é espera de envio: 'Aguardando envio'", (_caso, type, reason) => {
    estado.runs = [adiada(type, reason)];
    render(<ActivityTab />);
    expect(screen.queryByText("Aguardando envio")).not.toBeNull();
    expect(screen.queryByText("Aguardando")).toBeNull();
  });

  it("o turno em curso não é envio: 'Aguardando'", () => {
    estado.runs = [adiada("archive_conversation", "turno_em_curso")];
    render(<ActivityTab />);
    expect(screen.queryByText("Aguardando")).not.toBeNull();
    expect(screen.queryByText("Aguardando envio")).toBeNull();
  });
});
