/**
 * PUBLICA-SE O QUE FOI VISTO — a tela do agente, do clique até a recusa.
 *
 * A caixa de publicar mostra o rascunho que a página carregou. Se ele mudar
 * antes do clique (outra aba, outra pessoa, um aplicativo conectado), o servidor
 * recusa com `rascunho_mudou`. O que a TELA faz com isso:
 *
 *   1. manda junto, no publicar, a impressão do rascunho que a caixa mostrou;
 *   2. recusada, NÃO fecha a caixa nem mostra "falha": diz que o rascunho mudou
 *      e pede a página de novo;
 *   3. quando o rascunho novo chega, a caixa passa a mostrá-lo, e o formulário
 *      atrás dela também — senão ele ficaria com o conteúdo antigo marcado como
 *      alteração pendente, e "Salvar rascunho" gravaria o antigo por cima;
 *   4. confirmar de novo publica com a impressão NOVA.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";
const CREDENCIAL = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  acoes: { salvar: vi.fn(), publicar: vi.fn(), criar: vi.fn() },
  rota: { push: vi.fn(), refresh: vi.fn(), replace: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => h.rota,
  usePathname: () => `/app/ai/agents/${AGENTE}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: h.acoes.salvar,
  publishAgentAction: h.acoes.publicar,
  createMcpAgentAction: h.acoes.criar,
}));

import { AgentForm } from "@/app/app/ai/agents/[id]/_components/AgentForm";

const CREDENCIAIS = [
  {
    id: CREDENCIAL,
    provider: "anthropic",
    label: "chave da casa",
    is_active: true,
    validation_error: null,
    validated_at: "2026-01-01T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
  },
];
const SESSOES = [{ id: CANAL, display_name: "WhatsApp da clínica", status: "WORKING", phone_number: null }];

const AGENTE_ROW = {
  id: AGENTE,
  organization_id: ORG,
  name: "Recepção",
  description: "atende quem chega",
  priority: 3,
  model: "claude-sonnet-5",
  system_prompt: "x",
  is_active: true,
  is_default: false,
  config: {},
  guardrails: [],
  active_kb_version_id: null,
  kind: "mcp_agent",
  published_version_id: "v1",
  archived_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const PROMPT = "Você é a recepção da clínica. Atenda com educação.";

const PUBLICADA = {
  id: "v1",
  organization_id: ORG,
  agent_id: AGENTE,
  version_number: 1,
  status: "published",
  system_prompt: PROMPT,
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
  handoff_legal_enabled: true,
  proposal_ai_draft_enabled: true,
  cases_enabled: false,
  split_messages: false,
  split_max_chars: 600,
  followup: { enabled: false, flow_pointer_ids: [], send_window: null, callback_enabled: true },
  voz_enabled: false,
  voz_quando: "espelhar",
  voz_max_por_conversa: null,
  operator_enabled: false,
  operator_model: null,
  operator_tool_ids: [],
  pipeline_ids: [],
  knowledge_source_ids: [],
  trigger_config: null,
  published_at: "2026-01-01T00:00:00Z",
  superseded_at: null,
  created_at: "2026-01-01T00:00:00Z",
  created_by: null,
  inbound_debounce_ms: null,
  reply_min_interval_ms: null,
};

/** O rascunho v2 que a página carregou, e o mesmo rascunho regravado por fora. */
const VISTO = { ...PUBLICADA, id: "v2", version_number: 2, status: "draft", published_at: null, system_prompt: `${PROMPT}\nSeja breve.` };
const REGRAVADO = { ...VISTO, system_prompt: `${PROMPT}\nSeja breve e formal.` };
const IMPRESSAO_DO_VISTO = "a".repeat(64);
const IMPRESSAO_DO_REGRAVADO = "b".repeat(64);

function arvore(rascunho: typeof VISTO, impressao: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <AgentForm
        mode="edit"
        agent={AGENTE_ROW as never}
        credentials={CREDENCIAIS as never}
        channelSessions={SESSOES as never}
        draft={rascunho as never}
        published={PUBLICADA as never}
        base={rascunho as never}
        draftObsoleto={null}
        impressaoDoRascunho={impressao}
      />
    </QueryClientProvider>
  );
}

function abrir() {
  const { container, rerender } = render(arvore(VISTO, IMPRESSAO_DO_VISTO));
  return {
    /** O refresh que o servidor responde: a página de novo, com o rascunho de agora. */
    chegaOrascunhoNovo: () => rerender(arvore(REGRAVADO, IMPRESSAO_DO_REGRAVADO)),
    prompt: () => container.querySelector<HTMLTextAreaElement>("textarea.font-mono")!,
    publicar: () => screen.getByRole("button", { name: /^Publicar/ }),
    // `hidden`: com a caixa aberta, o formulário atrás dela sai da árvore acessível.
    salvar: () => screen.getByRole("button", { name: /salvar rascunho|salvando/i, hidden: true }),
  };
}

async function abrirACaixa(c: ReturnType<typeof abrir>) {
  fireEvent.click(c.publicar());
  return screen.findByRole("alertdialog");
}

function confirmar(caixa: HTMLElement) {
  fireEvent.click(within(caixa).getByRole("button", { name: "Publicar v2" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` não esvazia a fila de respostas `Once` de um caso que parou no meio.
  h.acoes.publicar.mockReset();
});

describe("publicar pela tela — o rascunho que a caixa mostrou", () => {
  it("a caixa mostra o que muda, e o publicar leva a impressão do rascunho mostrado", async () => {
    h.acoes.publicar.mockResolvedValue({ ok: true, data: { version_id: "v2", previous_version_id: "v1" } });
    const c = abrir();

    const caixa = await abrirACaixa(c);
    expect(within(caixa).getByTestId("o-que-muda").textContent).toContain("+ Seja breve.");
    confirmar(caixa);

    await waitFor(() => expect(h.acoes.publicar).toHaveBeenCalledWith(AGENTE, "v2", IMPRESSAO_DO_VISTO));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(h.toast.success).toHaveBeenCalled();
  });

  it("o rascunho mudou com a caixa aberta: nada de 'falha', a caixa fica, avisa e pede a página de novo", async () => {
    h.acoes.publicar.mockResolvedValue({ ok: false, error: "rascunho_mudou" });
    const c = abrir();

    confirmar(await abrirACaixa(c));

    const alerta = await screen.findByTestId("rascunho-mudou");
    expect(alerta.textContent).toContain("O rascunho mudou depois que você abriu esta caixa, e nada foi publicado.");
    expect(screen.getByRole("alertdialog"), "a caixa fechou com o rascunho por conferir").toBeInTheDocument();
    expect(h.rota.refresh).toHaveBeenCalledOnce();
    expect(h.toast.error, "a recusa virou 'Falha ao publicar: rascunho_mudou'").not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it("o rascunho novo chega: a caixa e o formulário passam a mostrá-lo, e confirmar publica com a impressão nova", async () => {
    h.acoes.publicar.mockResolvedValueOnce({ ok: false, error: "rascunho_mudou" });
    h.acoes.publicar.mockResolvedValueOnce({ ok: true, data: { version_id: "v2", previous_version_id: "v1" } });
    const c = abrir();
    confirmar(await abrirACaixa(c));
    await screen.findByTestId("rascunho-mudou");

    c.chegaOrascunhoNovo();

    const caixa = screen.getByRole("alertdialog");
    expect(within(caixa).getByTestId("o-que-muda").textContent).toContain("+ Seja breve e formal.");
    expect(within(caixa).getByTestId("rascunho-mudou")).toBeInTheDocument();
    // O formulário atrás da caixa acompanha: sem isto, "Salvar rascunho" ficaria
    // aceso com o texto antigo, pronto para gravá-lo por cima do rascunho novo.
    expect(c.prompt().value).toBe(REGRAVADO.system_prompt);
    expect(c.salvar()).toBeDisabled();

    confirmar(caixa);

    await waitFor(() =>
      expect(h.acoes.publicar).toHaveBeenLastCalledWith(AGENTE, "v2", IMPRESSAO_DO_REGRAVADO),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("fechar a caixa depois da recusa apaga o alerta: reabrir não repete um aviso vencido", async () => {
    h.acoes.publicar.mockResolvedValue({ ok: false, error: "rascunho_mudou" });
    const c = abrir();
    const caixa = await abrirACaixa(c);
    confirmar(caixa);
    await screen.findByTestId("rascunho-mudou");
    c.chegaOrascunhoNovo();

    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await abrirACaixa(c);

    expect(screen.queryByTestId("rascunho-mudou")).toBeNull();
  });
});
