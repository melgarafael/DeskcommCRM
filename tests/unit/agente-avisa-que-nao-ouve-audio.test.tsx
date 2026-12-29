/**
 * A TELA AVISA QUE O AGENTE NÃO VAI OUVIR ÁUDIO (#6324, #7022).
 *
 * Quem transcreve é a escada da ORGANIZAÇÃO, não o provedor do agente. Os casos
 * passam pela decisão de verdade (`agenteFicaSemOuvirAudio`, que roda a mesma
 * `decidirTranscricao` do worker) e entregam o resultado ao formulário real: um
 * teste só do componente passaria com a escada desligada da tela.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type * as ModuloDeEnv from "@/lib/env";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

const acoes = vi.hoisted(() => ({ salvar: vi.fn(), publicar: vi.fn(), criar: vi.fn() }));
const instalacao = vi.hoisted(() => ({ transcricao: "" }));

vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloDeEnv>();
  return {
    env: {
      ...real.env,
      get TRANSCRIPTION_API_KEY() {
        return instalacao.transcricao;
      },
      TRANSCRIPTION_MODEL: "",
      TRANSCRIPTION_BASE_URL: "",
      TRANSCRIPTION_LANGUAGES: "",
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/ai/agents/a1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
// O formulário tem links que conferem o papel de quem está logado (LinkPorPapel, #7123).
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: "admin" } }),
}));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: acoes.salvar,
  publishAgentAction: acoes.publicar,
  createMcpAgentAction: acoes.criar,
}));

import { AgentForm } from "@/app/app/ai/agents/[id]/_components/AgentForm";
import { agenteFicaSemOuvirAudio } from "@/lib/ai/pontos/transcricao-da-organizacao";

const ORG = "33333333-3333-4333-8333-333333333333";
const PROMPT = "Você é a Sofia, assistente do consultório. Atenda com acolhimento.";
const VALIDADA = "2026-12-01T00:00:00Z";

type Cenario = {
  llm?: Record<string, unknown>;
  credenciais?: { provider: string; validated_at: string | null; is_active?: boolean }[];
  binding?: Record<string, unknown> | null;
  erroDoBinding?: boolean;
  erroDasCredenciais?: boolean;
};

function semOuvir(c: Cenario): Promise<boolean> {
  const cadeia: Record<string, unknown> = {
    maybeSingle: async () => ({
      data: c.binding ?? null,
      error: c.erroDoBinding ? { message: "falhou" } : null,
    }),
  };
  for (const m of ["select", "eq"]) cadeia[m] = () => cadeia;
  return agenteFicaSemOuvirAudio({ from: () => cadeia } as never, ORG, {
    organizacao: { data: { settings: { llm: c.llm } }, error: null },
    credenciais: c.erroDasCredenciais
      ? { data: null, error: { message: "falhou" } }
      : { data: c.credenciais ?? [], error: null },
  });
}

const ANTHROPIC = { provider: "anthropic", default_model: "claude-sonnet-5" };
const ASSINATURA = { provider: "openai-assinatura", default_model: "gpt-5.6-sol" };
const SO_ANTHROPIC = [{ provider: "anthropic", validated_at: VALIDADA }];
const ligado = (provider: string, extra: Record<string, unknown> = {}) => ({
  purpose: "transcricao_de_audio",
  provider,
  credential_id: null,
  model_id: null,
  base_url: null,
  languages: null,
  is_enabled: true,
  ...extra,
});

function abrir(semOuvirAudio: boolean, { avancado = true, provider = "anthropic" } = {}) {
  window.localStorage.setItem("agente-configuracao-avancada", String(avancado));
  const v = {
    id: "v1",
    organization_id: ORG,
    agent_id: "a1",
    version_number: 1,
    status: "draft",
    system_prompt: PROMPT,
    provider,
    model: "claude-sonnet-5",
    credential_id: null,
    tool_ids: [],
    channel_session_id: null,
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: ["falar com humano", "atendente", "pessoa real"],
    handoff_tool_enabled: true,
    cases_enabled: false,
    split_messages: false,
    split_max_chars: 600,
    followup: { enabled: false, flow_pointer_ids: [] },
    operator_enabled: false,
    operator_model: null,
    operator_tool_ids: [],
    pipeline_ids: [],
    knowledge_source_ids: [],
    trigger_config: null,
    created_at: VALIDADA,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentForm
        mode="edit"
        agent={{ id: "a1", organization_id: ORG, name: "Sofia", description: "", priority: 0, config: {} } as never}
        credentials={[]}
        provedoresDaInstalacao={["anthropic"]}
        channelSessions={[]}
        draft={v as never}
        published={null}
        base={v as never}
        draftObsoleto={null}
        semOuvirAudio={semOuvirAudio}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  instalacao.transcricao = "";
  for (const k of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"]) vi.stubEnv(k, "");
  acoes.salvar.mockResolvedValue({ ok: true, data: { version_id: "v1", version_number: 1 } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("o editor avisa quando ninguém transcreve", () => {
  it.each([
    ["só a chave da Anthropic", { llm: ANTHROPIC, credenciais: SO_ANTHROPIC }],
    [
      "só a assinatura do ChatGPT",
      { llm: ASSINATURA, credenciais: [{ provider: "openai-assinatura", validated_at: VALIDADA }] },
    ],
    [
      "chave da OpenAI ainda não validada",
      { llm: ANTHROPIC, credenciais: [...SO_ANTHROPIC, { provider: "openai", validated_at: null }] },
    ],
    [
      "chave da OpenAI desativada",
      { llm: ANTHROPIC, credenciais: [{ provider: "openai", validated_at: VALIDADA, is_active: false }] },
    ],
    [
      "chave do ElevenLabs cadastrada, mas não escolhida no cartão",
      { llm: ANTHROPIC, credenciais: [...SO_ANTHROPIC, { provider: "elevenlabs", validated_at: VALIDADA }] },
    ],
  ] as [string, Cenario][])("%s", async (_nome, cenario) => {
    const sem = await semOuvir(cenario);
    expect(sem).toBe(true);
    abrir(sem);
    const aviso = screen.getByTestId("aviso-sem-ouvir-audio");
    expect(aviso).toHaveTextContent(/não vai ouvir os áudios/i);
    expect(aviso).toHaveTextContent(/OpenAI ou do ElevenLabs/);
    expect(aviso.querySelector('a[href="/app/ai/providers"]')).not.toBeNull();
    expect(aviso.querySelector('a[href="/app/ai/credentials"]')).not.toBeNull();
  });

  it("aparece também no modo simples, que é como o agente novo abre", async () => {
    abrir(await semOuvir({ llm: ANTHROPIC, credenciais: SO_ANTHROPIC }), { avancado: false });
    expect(screen.getAllByTestId("aviso-sem-ouvir-audio")).toHaveLength(1);
  });

  it("não impede salvar", async () => {
    abrir(await semOuvir({ llm: ANTHROPIC, credenciais: SO_ANTHROPIC }));
    expect(screen.getByTestId("aviso-sem-ouvir-audio")).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue(PROMPT), { target: { value: `${PROMPT} Seja breve.` } });
    fireEvent.click(screen.getByRole("button", { name: /salvar rascunho/i }));
    await waitFor(() => expect(acoes.salvar).toHaveBeenCalledTimes(1));
  });
});

describe("o editor se cala quando há transcrição por outro caminho", () => {
  it.each([
    [
      "chave da OpenAI da organização",
      { llm: ANTHROPIC, credenciais: [...SO_ANTHROPIC, { provider: "openai", validated_at: VALIDADA }] },
    ],
    [
      "ElevenLabs escolhido no cartão",
      {
        llm: ASSINATURA,
        credenciais: [{ provider: "elevenlabs", validated_at: VALIDADA }],
        binding: ligado("elevenlabs", { model_id: "scribe_v1" }),
      },
    ],
    [
      "serviço compatível da organização",
      {
        llm: ANTHROPIC,
        credenciais: [{ provider: "custom", validated_at: VALIDADA }],
        binding: ligado("custom", { model_id: "whisper-large-v3", base_url: "https://voz.exemplo.invalid/v1" }),
      },
    ],
    [
      "organização no Gemini",
      {
        llm: { provider: "google", default_model: "gemini-3.5-flash" },
        credenciais: [{ provider: "google", validated_at: VALIDADA }],
      },
    ],
    [
      "organização na OpenRouter, mesmo sem modelo padrão",
      { llm: { provider: "openrouter" }, credenciais: [{ provider: "openrouter", validated_at: VALIDADA }] },
    ],
  ] as [string, Cenario][])("%s", async (_nome, cenario) => {
    const sem = await semOuvir(cenario);
    expect(sem).toBe(false);
    abrir(sem);
    expect(screen.queryByTestId("aviso-sem-ouvir-audio")).toBeNull();
  });

  it("chave da OpenAI ou serviço de transcrição da instalação", async () => {
    const cenario = { llm: ANTHROPIC, credenciais: SO_ANTHROPIC };
    vi.stubEnv("OPENAI_API_KEY", "chave-de-controle");
    expect(await semOuvir(cenario)).toBe(false);
    vi.stubEnv("OPENAI_API_KEY", "");
    instalacao.transcricao = "chave-de-controle";
    expect(await semOuvir(cenario)).toBe(false);
  });

  it("leitura que falhou não vira afirmação de que falta chave", async () => {
    expect(await semOuvir({ llm: ANTHROPIC, erroDasCredenciais: true })).toBe(false);
    expect(await semOuvir({ llm: ANTHROPIC, credenciais: SO_ANTHROPIC, erroDoBinding: true })).toBe(false);
  });
});

/** As páginas são de servidor e grandes: o que se perde nelas é a fiação. */
it.each(["app/app/ai/agents/[id]/page.tsx", "app/app/ai/agents/new/page.tsx"])(
  "%s entrega a decisão da escada ao formulário",
  (arquivo) => {
    expect(readFileSync(arquivo, "utf8")).toMatch(/semOuvirAudio=\{await agenteFicaSemOuvirAudio\(/);
  },
);
it("AgentTabs repassa a decisão ao formulário", () => {
  expect(readFileSync("app/app/ai/agents/[id]/_components/AgentTabs.tsx", "utf8")).toContain(
    "semOuvirAudio={props.semOuvirAudio}",
  );
});
