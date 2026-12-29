/**
 * A CONFIRMAÇÃO DE "INICIAR ENVIO" DIZ QUANDO A CAMPANHA SAI (#6145, saída 2).
 *
 * Quem confirmava às 5h via a campanha virar "Enviando" e nada sair até as 7h,
 * sem uma palavra na tela: a janela que segurava era a do NÚMERO, que vale
 * 7h–22h mesmo para quem nunca abriu Conexões › Proteção de envio.
 *
 * Os casos passam pela rota REAL (`GET /api/v1/campaigns/:id`, com o PostgREST
 * em memória) e entregam a resposta dela à tela. Um objeto pronto de mock
 * esconderia justamente o que faltava: a tela não recebia a janela do número.
 */
import { createClient as criarSupabase } from "@supabase/supabase-js";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/campaigns/[id]/route";

import { DetalheDaCampanha } from "./_client";

const deps = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), campanha: null as unknown }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.auth,
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({ data: deps.campanha, isLoading: false, isError: false, refetch: vi.fn() }),
  useMetricasDaCampanha: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
  useDestinatarios: () => ({ data: { pages: [] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: vi.fn(), isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: () => "Número",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const PRINCIPAL = "44444444-4444-4444-8444-444444444444";
const EXTRA = "55555555-5555-4555-8555-555555555555";

type Linha = Record<string, unknown>;

const BASE: Linha = {
  id: CAMPANHA,
  organization_id: ORG,
  name: "Reativação",
  status: "ready",
  channel_session_id: PRINCIPAL,
  message_body: "Oi",
  message_mode: "text",
  base_legal: "consent",
  audience_filter: {},
  snapshot_total: 3,
  snapshot_eligible: 3,
  snapshot_excluded: 0,
  janela_inicio_hora: null,
  janela_fim_hora: null,
  velocidade: "gradual",
};

/** Carrega a campanha pela rota REAL, abre a confirmação e devolve o texto dela. */
async function confirmar(opcoes: {
  campanha?: Linha;
  knobs?: Linha[];
  extras?: string[];
  tabelaQueFalha?: string;
  fusoDaOrg?: string;
}): Promise<string> {
  const tabelas: Record<string, Linha[]> = {
    campaigns: [{ ...BASE, ...opcoes.campanha }],
    channel_knobs: (opcoes.knobs ?? []).map((k) => ({ organization_id: ORG, ...k })),
    organizations: [{ id: ORG, timezone: opcoes.fusoDaOrg ?? "America/Sao_Paulo" }],
    campaign_channel_sessions: (opcoes.extras ?? []).map((id) => ({
      organization_id: ORG,
      campaign_id: CAMPANHA,
      channel_session_id: id,
    })),
  };
  const client = criarSupabase("http://postgrest.invalid", "chave-sintetica", {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        const tabela = url.pathname.split("/").at(-1)!;
        if (tabela === opcoes.tabelaQueFalha) {
          return Response.json({ message: "sem banco", code: "XX000" }, { status: 400 });
        }
        let linhas = tabelas[tabela] ?? [];
        for (const [coluna, filtro] of url.searchParams) {
          if (filtro.startsWith("eq.")) linhas = linhas.filter((l) => l[coluna] === filtro.slice(3));
        }
        const colunas = (url.searchParams.get("select") ?? "id").split(",").map((c) => c.trim());
        return Response.json(
          linhas.map((l) => Object.fromEntries(colunas.map((c) => [c, l[c] ?? null]))),
        );
      },
    },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  deps.auth.mockResolvedValue({
    ok: true,
    supabase: client,
    organizationId: ORG,
    idioma: "pt-BR",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  });
  deps.admin.mockReturnValue(client);
  const res = await GET(new NextRequest(`http://localhost/api/v1/campaigns/${CAMPANHA}`), {
    params: Promise.resolve({ id: CAMPANHA }),
  });
  expect(res.status).toBe(200);
  deps.campanha = ((await res.json()) as { data: unknown }).data;

  render(<DetalheDaCampanha id={CAMPANHA} />);
  fireEvent.click(screen.getByRole("button", { name: "Iniciar envio" }));
  expect(screen.getByRole("button", { name: "Confirmar" })).toBeEnabled();
  return screen.queryByTestId("quando-comeca")?.textContent ?? "";
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

/** Segunda-feira, 28/12/2026, na hora dada de São Paulo (UTC-3). */
const emSaoPaulo = (hora: string) => vi.setSystemTime(new Date(`2026-12-28T${hora}:00-03:00`));

it("dentro das duas janelas, diz que o envio começa agora", async () => {
  emSaoPaulo("10:00");
  expect(await confirmar({ campanha: { janela_inicio_hora: 9, janela_fim_hora: 18 } })).toMatch(
    /o envio começa agora/,
  );
});

it("às 5h, sem janela na campanha nem no número, diz que espera as 7h do número", async () => {
  emSaoPaulo("05:00");
  const texto = await confirmar({});
  expect(texto).toMatch(/A campanha espera/);
  expect(texto).toMatch(/28\/12.*07:00/);
  expect(texto).toContain("America/Sao_Paulo");
  expect(texto).not.toMatch(/agora/);
});

it("fora da janela da campanha, diz a partir de que hora pode sair", async () => {
  emSaoPaulo("11:00");
  expect(await confirmar({ campanha: { janela_inicio_hora: 15, janela_fim_hora: 18 } })).toMatch(
    /28\/12.*15:00/,
  );
});

it("conta no fuso da conexão, não no de quem olha", async () => {
  // 10h em São Paulo são 22h em Tóquio: o número de lá só abre às 7h do dia 29.
  emSaoPaulo("10:00");
  const texto = await confirmar({
    knobs: [{ channel_session_id: PRINCIPAL, timezone: "Asia/Tokyo" }],
  });
  expect(texto).toMatch(/29\/12.*07:00/);
  expect(texto).toContain("Asia/Tokyo");
});

it("no rodízio, basta um dos números estar no horário", async () => {
  emSaoPaulo("05:00");
  expect(
    await confirmar({
      extras: [EXTRA],
      knobs: [{ channel_session_id: EXTRA, window_start_hour: 0, window_end_hour: 24 }],
    }),
  ).toMatch(/o envio começa agora/);
});

it("no broadcast só o número principal conta, como no despacho", async () => {
  emSaoPaulo("05:00");
  expect(
    await confirmar({
      campanha: { velocidade: "transmissao", message_mode: "template" },
      extras: [EXTRA],
      knobs: [{ channel_session_id: EXTRA, window_start_hour: 0, window_end_hour: 24 }],
    }),
  ).toMatch(/28\/12.*07:00/);
});

it("horários que nunca se encontram: avisa que nada sai", async () => {
  emSaoPaulo("10:00");
  const texto = await confirmar({ campanha: { janela_inicio_hora: 22, janela_fim_hora: 24 } });
  expect(texto).toMatch(/nenhuma mensagem sai/);
});

it.each(["channel_knobs", "organizations"])(
  "sem conseguir ler %s, não promete agora e diz onde conferir",
  async (tabelaQueFalha) => {
    emSaoPaulo("10:00");
    const texto = await confirmar({ tabelaQueFalha });
    expect(texto).toMatch(/horário de proteção do número também vale/);
    expect(texto).not.toMatch(/agora/);
    expect(screen.getByRole("link", { name: "Conexões › Proteção de envio" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
  },
);
