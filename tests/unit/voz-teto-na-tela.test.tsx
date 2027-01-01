import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const { salvar } = vi.hoisted(() => ({ salvar: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/ai/agents/a",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: salvar,
  publishAgentAction: vi.fn(),
  createMcpAgentAction: vi.fn(),
}));

import { AgentForm } from "@/app/app/ai/agents/[id]/_components/AgentForm";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";
const CANAL = "22222222-2222-4222-8222-222222222222";
const CREDENCIAL = "55555555-5555-4555-8555-555555555555";
const ROTULO = "Máximo de notas de voz por conversa em 24 horas";

function abrir(vozQuando: string, maximo: number | null) {
  const agente = {
    id: AGENTE,
    organization_id: ORG,
    name: "Sofia",
    description: "assistente",
    priority: 0,
    model: "claude-sonnet-5",
    system_prompt: "x",
    config: {},
    guardrails: [],
    kind: "mcp_agent",
    published_version_id: "v1",
    archived_at: null,
  };
  const versao = {
    id: "v1",
    organization_id: ORG,
    agent_id: AGENTE,
    version_number: 1,
    status: "published",
    system_prompt: "Você é a Sofia, assistente da loja. Atenda com calma.",
    provider: "anthropic",
    model: "claude-sonnet-5",
    credential_id: CREDENCIAL,
    tool_ids: [],
    channel_session_id: CANAL,
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: [],
    handoff_tool_enabled: true,
    cases_enabled: false,
    split_messages: false,
    split_max_chars: 600,
    followup: { enabled: false, flow_pointer_ids: [] },
    voz_enabled: true,
    voz_quando: vozQuando,
    voz_max_por_conversa: maximo,
    operator_enabled: false,
    operator_model: null,
    operator_tool_ids: [],
    pipeline_ids: [],
    knowledge_source_ids: [],
    trigger_config: null,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentForm
        mode="edit"
        agent={agente as never}
        credentials={[{ id: CREDENCIAL, provider: "anthropic", label: "chave", is_active: true }] as never}
        channelSessions={[{ id: CANAL, label: "WhatsApp", status: "WORKING" }] as never}
        draft={null}
        published={versao as never}
        base={versao as never}
        draftObsoleto={null}
      />
    </QueryClientProvider>,
  );
}

async function digitarESalvar(valor: string) {
  fireEvent.change(screen.getByLabelText(ROTULO), { target: { value: valor } });
  fireEvent.click(screen.getByRole("button", { name: /salvar rascunho/i }));
  await waitFor(() => expect(salvar).toHaveBeenCalled());
  return salvar.mock.calls[0]![1] as { voz_max_por_conversa: number | null };
}

describe("máximo de notas de voz na tela do agente", () => {
  beforeEach(() => {
    salvar.mockReset().mockResolvedValue({ ok: true, data: { version_id: "v2", version_number: 2 } });
  });

  it("aparece vazio só quando o agente decide", () => {
    abrir("agente_decide", null);
    expect(screen.getByLabelText(ROTULO)).toHaveValue(null);
  });

  it.each(["espelhar", "quando_pede", "sempre", "nunca"])("não aparece em %s", (quando) => {
    abrir(quando, 3);
    expect(screen.queryByLabelText(ROTULO)).toBeNull();
  });

  it("salva o número digitado", async () => {
    abrir("agente_decide", null);
    expect(await digitarESalvar("3")).toMatchObject({ voz_max_por_conversa: 3 });
  });

  it("apagar o número volta a ficar sem máximo", async () => {
    abrir("agente_decide", 3);
    expect(await digitarESalvar("")).toMatchObject({ voz_max_por_conversa: null });
  });

  it.each([
    ["0", 1],
    ["500", 100],
  ])("ajusta %s para %s", (digitado, fica) => {
    abrir("agente_decide", null);
    fireEvent.change(screen.getByLabelText(ROTULO), { target: { value: digitado } });
    expect(screen.getByLabelText(ROTULO)).toHaveValue(fica);
  });
});
