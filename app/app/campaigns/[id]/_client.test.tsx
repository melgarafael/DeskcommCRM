// app/app/campaigns/[id]/_client.test.tsx
/**
 * O DETALHE DE UMA CAMPANHA DE E-MAIL ABRE (#5440).
 *
 * Campanha de e-mail não tem número: `campaigns.channel_session_id` é nulo
 * (baseline, `campaigns_numero_ou_email_check`). O nome do número da frase do
 * modo de teste (#5386) era calculado em toda pintura com `.slice` no id, e o
 * nulo derrubava a tela inteira com TypeError.
 *
 * O mesmo nulo entrava no pool de números do card de Progresso (#5421) como se
 * fosse um número: um item sem rótulo, cujo `.slice` estourava. O pool é feito
 * só dos ids que existem, e uma campanha sem número não acusa "nenhum número
 * conectado" — ela não usa número nenhum.
 *
 * #5451 — O ASSUNTO NO DETALHE DA CAMPANHA DE E-MAIL, da rota até a tela.
 * A tela sempre soube desenhar o assunto (`c.email_subject` no card Mensagem)
 * e o tipo `CampanhaDetalhada` sempre o declarou. O que faltava era o dado: a
 * lista `COLUNAS` do `GET /api/v1/campaigns/:id` não pedia `email_subject`, o
 * PostgREST devolvia o objeto sem a chave e o cartão caía no
 * `{c.email_subject && …}`.
 *
 * Por isso o teste do assunto NÃO mocka `useCampanha` com um objeto pronto —
 * era exatamente esse mock que escondia o defeito. Ele chama o handler GET de
 * verdade (com o transporte PostgREST em memória, que só devolve as colunas do
 * `select`) e entrega a resposta da rota à tela. Sem `email_subject` em
 * `COLUNAS`, o assunto some e o teste reprova.
 */
import { createClient as criarSupabase } from "@supabase/supabase-js";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { GET } from "@/app/api/v1/campaigns/[id]/route";

import type { Metricas } from "@/hooks/campanhas/useCampanhas";

import { DetalheDaCampanha } from "./_client";

const papel = vi.hoisted(() => ({ atual: "admin" }));
const estado = vi.hoisted(() => ({
  destinatarios: [] as unknown[],
  status: "ready" as string,
  metricas: undefined as unknown,
  erroDeMetricas: false,
  tentarMetricas: vi.fn(),
}));

const campanha = vi.hoisted(() => ({
  data: {
    id: "c1",
    name: "Newsletter de novembro",
    status: "ready",
    channel_session_id: null as string | null,
    channel_session_ids: [] as string[],
    snapshot_total: 3,
    snapshot_eligible: 3,
    snapshot_excluded: 0,
    scheduled_at: null,
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    created_at: "2026-11-30T00:00:00Z",
    created_by: null,
    message_mode: "text",
    description: null,
    message_body: "Oi {{nome}}",
    email_subject: "Novidades do mês",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    content_version: 1,
    prepared_at: null,
    paused_at: null,
    failure_code: null,
    intervalo_segundos: null,
    janela_inicio_hora: null as number | null,
    janela_fim_hora: null as number | null,
    teto_diario: null,
    teto_horario: null,
    modo_de_teste: null,
  },
}));

// A rota REAL do #5451 depende destes dois; o teste entrega a resposta dela à tela.
const deps = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.auth,
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({
    data: { ...campanha.data, status: estado.status },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMetricasDaCampanha: () => ({ data: estado.metricas, isError: estado.erroDeMetricas, refetch: estado.tentarMetricas }),
  useDestinatarios: () => ({ data: { pages: [{ data: estado.destinatarios }] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: vi.fn(), isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

/** Fila parada e NADA enviado — o estado em que o card de Progresso acusa. */
const PARADA: Metricas = {
  contagem: {
    total: 8,
    elegiveis: 8,
    excluidos: 0,
    pendentes: 8,
    naFila: 8,
    enviando: 0,
    enviados: 0,
    entregues: 0,
    lidos: 0,
    responderam: 0,
    falharam: 0,
    cancelados: 0,
    optOut: 0,
  },
  taxas: { entrega: null, leitura: null, resposta: null, falha: null, optOut: null },
  progresso: 0,
  parcial: false,
};

afterEach(() => {
  papel.atual = "admin";
  estado.destinatarios = [];
  estado.status = "ready";
  campanha.data.janela_inicio_hora = null;
  campanha.data.janela_fim_hora = null;
  estado.metricas = undefined;
  estado.erroDeMetricas = false;
  estado.tentarMetricas.mockClear();
});

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const ASSUNTO = "Novidades de outubro";

/** #5451: a linha que o PostgREST devolve quando `email_subject` está no select. */
const LINHA = {
  id: CAMPANHA,
  organization_id: ORG,
  name: "Reativação de clientes parados",
  description: null as string | null,
  status: "draft",
  channel_session_id: null as string | null,
  message_body: "Olá! Passando para contar as novidades.",
  email_subject: ASSUNTO as string | null,
  base_legal: "consent",
  lia_ref: null as string | null,
  audience_filter: {},
  audience_version: 1,
  content_version: 1,
  snapshot_total: 1,
  snapshot_eligible: 1,
  snapshot_excluded: 0,
  scheduled_at: null,
  prepared_at: null,
  started_at: null,
  paused_at: null,
  completed_at: null,
  cancelled_at: null,
  failure_code: null as string | null,
  failure_detail: null as string | null,
  intervalo_segundos: null,
  janela_inicio_hora: null,
  janela_fim_hora: null,
  teto_diario: null,
  teto_horario: null,
  pipeline_id: null,
  stage_id: null,
  agent_id: null,
  created_at: "2026-11-30T12:00:00.000Z",
  created_by: null,
  message_mode: "email",
  provider_template_name: null,
  provider_template_language: null,
  provider_template_variables: {},
  velocidade: "gradual",
  provider_broadcast_id: null,
  split_messages: false,
};

/** Carrega a campanha pela rota REAL e deixa o corpo pronto para a tela. */
async function carregarPelaRota() {
  const transporte: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const tabela = url.pathname.split("/").at(-1);
    let dados: Array<Record<string, unknown>> = tabela === "campaigns" ? [LINHA] : [];
    for (const [coluna, filtro] of url.searchParams) {
      if (filtro.startsWith("eq.")) dados = dados.filter((l) => l[coluna] === filtro.slice(3));
    }
    // Só as colunas pedidas, como o PostgREST: é o que torna o teste vermelho
    // quando `email_subject` sai do `select`.
    const colunas = String(url.searchParams.get("select") ?? "id")
      .split(",")
      .map((c) => c.trim());
    return Response.json(dados.map((l) => Object.fromEntries(colunas.map((c) => [c, l[c]]))));
  };
  const client = criarSupabase("http://postgrest.invalid", "chave-sintetica", {
    global: { fetch: transporte },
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
  const json = (await res.json()) as { data: Record<string, unknown> };
  // A tela recebe o que a rota devolveu — não um objeto pronto de mock.
  campanha.data = json.data as unknown as typeof campanha.data;
}

describe("detalhe da campanha de e-mail (sem número)", () => {
  it("abre e mostra a campanha, sem derrubar a tela", () => {
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByText("Newsletter de novembro")).toBeInTheDocument();
    expect(screen.getByText(/Novidades do mês/)).toBeInTheDocument();
  });

  /**
   * O pool de números NÃO ganha um item para o `channel_session_id` nulo: a
   * campanha de e-mail não tem número, então não há "número caído" a acusar —
   * dizer "nenhum número conectado" seria inventar um problema que não existe.
   */
  it("em andamento e sem número, não acusa 'nenhum número conectado'", () => {
    estado.status = "running";
    estado.metricas = PARADA;

    render(<DetalheDaCampanha id="c1" />);

    expect(screen.getByText("Newsletter de novembro")).toBeInTheDocument();
    expect(screen.getByText("Progresso")).toBeInTheDocument();
    expect(screen.queryByTestId("o-que-segura")).toBeNull();
  });
});

describe("detalhe da campanha de e-mail: o assunto na tela", () => {
  it("mostra 'Assunto: <email_subject>' com o dado que a rota devolve", async () => {
    vi.clearAllMocks();
    await carregarPelaRota();
    render(<DetalheDaCampanha id={CAMPANHA} />);
    const assunto = await screen.findByText(new RegExp(ASSUNTO));
    expect(assunto.textContent).toBe(`Assunto: ${ASSUNTO}`);
    // O corpo continua ao lado: assunto não substitui mensagem.
    expect(screen.getByText(/Passando para contar as novidades/)).toBeTruthy();
  });

  it("campanha de WhatsApp não inventa assunto na tela", async () => {
    vi.clearAllMocks();
    LINHA.email_subject = null;
    LINHA.message_mode = "text";
    await carregarPelaRota();
    render(<DetalheDaCampanha id={CAMPANHA} />);
    await screen.findByText(/Passando para contar as novidades/);
    expect(screen.queryByText(/^Assunto/)).toBeNull();
    LINHA.email_subject = ASSUNTO;
    LINHA.message_mode = "email";
  });
});

describe("campaign delivery metrics", () => {
  it("leaves unavailable counts blank and can retry after a metrics error", () => {
    estado.erroDeMetricas = true;
    render(<DetalheDaCampanha id="c1" />);

    const sent = screen.getByText("Enviadas", { selector: "p" }).parentElement!;
    expect(within(sent).getByText("—")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Não foi possível atualizar as métricas da campanha.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(estado.tentarMetricas).toHaveBeenCalledOnce();
  });

  it("keeps the last readable counts if an automatic refresh fails", () => {
    estado.erroDeMetricas = true;
    estado.metricas = {
      ...PARADA,
      contagem: { ...PARADA.contagem, enviados: 4 },
    };
    render(<DetalheDaCampanha id="c1" />);

    const sent = screen.getByText("Enviadas", { selector: "p" }).parentElement!;
    expect(within(sent).getByText("4")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Não foi possível atualizar as métricas da campanha.");
  });
});

it.each([
  ["ready", "Iniciar envio"],
  ["paused", "Retomar"],
])("waits for a saved repair of a one-sided window when %s", (status, label) => {
  estado.status = status;
  campanha.data.janela_inicio_hora = 15;
  const { rerender } = render(<DetalheDaCampanha id="c1" />);
  const start = screen.getByRole("button", { name: label });
  const save = screen.getByRole("button", { name: "Salvar ritmo" });
  expect(start).toBeDisabled();
  expect(save).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancelar campanha" })).toBeEnabled();

  fireEvent.change(screen.getByLabelText("Parar de enviar às (hora)"), { target: { value: "18" } });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  expect(start).toBeDisabled();
  campanha.data.janela_fim_hora = 18;
  rerender(<DetalheDaCampanha id="c1" />);
  expect(start).toBeEnabled();
});

it("blocks an open confirmation when the operator enters only an end hour", () => {
  render(<DetalheDaCampanha id="c1" />);
  fireEvent.click(screen.getByRole("button", { name: "Iniciar envio" }));
  const confirm = screen.getByRole("button", { name: "Confirmar" });
  const end = screen.getByLabelText("Parar de enviar às (hora)");
  fireEvent.change(end, { target: { value: "18" } });
  expect(confirm).toBeDisabled();
  expect(screen.getByRole("button", { name: "Salvar ritmo" })).toBeDisabled();
  const start = screen.getByLabelText("Enviar só a partir das (hora)");
  expect(start).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(start, { target: { value: "15" } });
  expect(screen.getByRole("button", { name: "Salvar ritmo" })).toBeEnabled();
  expect(confirm).toBeDisabled();
  fireEvent.change(start, { target: { value: "" } });
  fireEvent.change(end, { target: { value: "" } });
  expect(confirm).toBeEnabled();
});

it("exibe a miniatura e o link Abrir arquivo quando a campanha tem imagem salva (#6888)", () => {
  const anterior = { ...campanha.data };
  Object.assign(campanha.data, {
    message_mode: "text",
    midia_storage_path: "org/campaigns/22222222-2222-4222-8222-222222222222.png",
    midia_media_mime: "image/png",
    midia_media_size_bytes: 2_153_190,
    midia_url: "https://storage.local/signed/natal.png",
  });
  try {
    render(<DetalheDaCampanha id="c1" />);
    const img = screen.getByRole("img", { name: "Mídia anexada" });
    expect(img).toHaveAttribute("src", "https://storage.local/signed/natal.png");
    const link = screen.getByRole("link", { name: "Abrir arquivo" });
    expect(link).toHaveAttribute("href", "https://storage.local/signed/natal.png");
  } finally {
    Object.assign(campanha.data, anterior);
    delete (campanha.data as Record<string, unknown>).midia_storage_path;
    delete (campanha.data as Record<string, unknown>).midia_media_mime;
    delete (campanha.data as Record<string, unknown>).midia_media_size_bytes;
    delete (campanha.data as Record<string, unknown>).midia_url;
  }
});

it("mantém a primeira URL da prévia entre as recargas enquanto o arquivo é o mesmo (#6890)", () => {
  // Em envio o detalhe recarrega a cada 10 s e cada GET assina uma URL nova;
  // trocar o `src` baixaria a imagem de novo a cada recarga.
  const anterior = { ...campanha.data };
  const caminho = "org/campaigns/22222222-2222-4222-8222-222222222222.png";
  Object.assign(campanha.data, {
    message_mode: "text",
    midia_storage_path: caminho,
    midia_media_mime: "image/png",
    midia_media_size_bytes: 2_153_190,
    midia_url: "https://storage.local/signed/natal.png?token=1",
  });
  try {
    const { rerender } = render(<DetalheDaCampanha id="c1" />);
    Object.assign(campanha.data, { midia_url: "https://storage.local/signed/natal.png?token=2" });
    rerender(<DetalheDaCampanha id="c1" />);
    expect(screen.getByRole("img", { name: "Mídia anexada" })).toHaveAttribute(
      "src",
      "https://storage.local/signed/natal.png?token=1",
    );
    // O link NÃO fica preso: a URL vale 24 h e a tela pode ficar aberta mais que isso.
    expect(screen.getByRole("link", { name: "Abrir arquivo" })).toHaveAttribute(
      "href",
      "https://storage.local/signed/natal.png?token=2",
    );

    // A miniatura guardada venceu: troca para a mais recente.
    fireEvent.error(screen.getByRole("img", { name: "Mídia anexada" }));
    expect(screen.getByRole("img", { name: "Mídia anexada" })).toHaveAttribute(
      "src",
      "https://storage.local/signed/natal.png?token=2",
    );
    // A mais recente também falhou: aviso no lugar da miniatura, link mantido.
    fireEvent.error(screen.getByRole("img", { name: "Mídia anexada" }));
    expect(screen.queryByRole("img", { name: "Mídia anexada" })).toBeNull();
    expect(screen.getByText("Não foi possível carregar a prévia do arquivo.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir arquivo" })).toHaveAttribute(
      "href",
      "https://storage.local/signed/natal.png?token=2",
    );

    // Arquivo trocado: a URL nova vale.
    Object.assign(campanha.data, {
      midia_storage_path: "org/campaigns/44444444-4444-4444-8444-444444444444.png",
      midia_url: "https://storage.local/signed/outro.png?token=3",
    });
    rerender(<DetalheDaCampanha id="c1" />);
    expect(screen.getByRole("img", { name: "Mídia anexada" })).toHaveAttribute(
      "src",
      "https://storage.local/signed/outro.png?token=3",
    );
  } finally {
    Object.assign(campanha.data, anterior);
    delete (campanha.data as Record<string, unknown>).midia_storage_path;
    delete (campanha.data as Record<string, unknown>).midia_media_mime;
    delete (campanha.data as Record<string, unknown>).midia_media_size_bytes;
    delete (campanha.data as Record<string, unknown>).midia_url;
  }
});

describe.each(["pre_go_live", "pre_go_live_indisponivel"])("falha %s do destinatário", (codigo) => {
  function abrir() {
    estado.destinatarios = [
      {
        id: "d1",
        contact_id: "p1",
        status: "failed",
        eligibility_status: "eligible",
        codigo_da_falha: codigo,
        contacts: { name: "Maria", display_name: null },
      },
    ];
    render(<DetalheDaCampanha id="c1" />);
    return within(screen.getByTestId("motivo-da-falha"));
  }

  it("o administrador vê o motivo com o link para Conexões", () => {
    const motivo = abrir();
    expect(motivo.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
  });

  it("o gerente vê o motivo com o pedido a quem administra, sem o link", () => {
    papel.atual = "manager";
    const motivo = abrir();
    expect(motivo.getByText(/Configurar acesso da IA/)).toHaveTextContent("Peça a quem administra");
    expect(motivo.queryByRole("link")).toBeNull();
  });
});
