import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextRequest } from "next/server";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";
import { ApiError } from "@/lib/api/types";
import { createClient } from "@/lib/supabase/server";

/**
 * MOVER O NEGÓCIO DE ETAPA SEM SAIR DA CONVERSA.
 *
 * Medido numa loja que vende pelo WhatsApp (26/09/2026): o cliente confirmava o
 * pedido na conversa e, para passar o negócio a "Pedido confirmado", quem
 * atendia tinha de sair do Inbox, abrir o quadro, achar o card e arrastá-lo. O
 * painel mostrava "Funil · Etapa" e não deixava mudar.
 *
 * O que estes casos guardam, e por que cada um:
 *
 *  1. **A rota devolve a etapa atual e as etapas ATIVAS, na ordem do quadro.**
 *     Sem `stage_id` o seletor não sabe onde o negócio está; com etapa
 *     arquivada na lista, a tela ofereceria um destino que o quadro não mostra.
 *     O dublê serve o embed da fixture com ou sem o `select` pedi-lo, então a
 *     string do `select` é espionada — senão apagar o embed deixaria isto verde.
 *  2. **O seletor move pelo MESMO caminho do "Mover para…" do quadro**
 *     (`/api/v1/leads/bulk`, ação `move`): é ele que grava atividade, evento e
 *     auditoria. Um PATCH direto no lead moveria o card sem nada disso, e a
 *     etapa que avisa na Central deixaria de avisar quando movida pela conversa.
 *  3. **Etapa de perda é oferecida, mas não move direto** — ela pede motivo, então
 *     abre o `LoseLeadDialog` do quadro, com os motivos do funil que a rota
 *     devolve (o quadro não está em cache aqui). Mover direto seria perder sem
 *     motivo (issue #2871).
 *  4. **Resposta antiga (sem as etapas) não desenha seletor vazio.**
 */

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// A sessão do crm-summary passa por `resolveAuthDual`, que lê o cookie da organização
// ativa e o usuário: aqui só o banco falso importa, então os dois portões ficam fixos.
vi.mock("@/lib/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/server")>()),
  loadAuthUser: vi.fn(async () => ({ id: "u-1", idioma: "pt-BR", organizations: [] })),
}));
vi.mock("@/lib/auth/require-role", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/require-role")>()),
  orgAtivaDaApi: vi.fn(async () => ({
    ok: true,
    org: { orgId: "org-1", name: "Org", role: "agent" },
  })),
}));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes: async () => new Map() }));

const ORG = "org-1";
const CONTATO = "c0000000-0000-4000-8000-000000000001";

type Linha = Record<string, unknown>;

function valor(linha: Linha, caminho: string): unknown {
  return caminho.split(".").reduce<unknown>((acc, parte) => (acc as Linha | null)?.[parte], linha);
}

function bancoFalso(tabelas: Record<string, Linha[]>) {
  const selects: string[] = [];
  const from = (tabela: string) => {
    let linhas = [...(tabelas[tabela] ?? [])];
    let limite = Infinity;
    const chain = {
      select: (cols: string) => (selects.push(cols), chain),
      eq: (col: string, val: unknown) => ((linhas = linhas.filter((l) => valor(l, col) === val)), chain),
      is: (col: string, val: unknown) => ((linhas = linhas.filter((l) => (valor(l, col) ?? null) === val)), chain),
      not: (col: string, _op: string, val: unknown) => ((linhas = linhas.filter((l) => (valor(l, col) ?? null) !== val)), chain),
      order: () => chain,
      limit: (n: number) => ((limite = n), chain),
      maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: linhas.slice(0, limite), error: null }).then(res),
    };
    return chain;
  };
  return { auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) }, from, selects, rpc: vi.fn(async () => ({ data: null, error: null })) };
}

describe("crm-summary: a etapa do negócio e as etapas do funil", () => {
  it("devolve stage_id, as etapas ativas e a regra do motivo de ganho", async () => {
    const banco = bancoFalso({
      contacts: [{ id: CONTATO, organization_id: ORG }],
      crm_leads: [
        {
          id: "l-1", organization_id: ORG, contact_id: CONTATO, title: "Pedido", status: "open",
          value_cents: null, currency: null, updated_at: "2026-09-26T12:00:00.000Z",
          pipeline_id: "p-1", stage_id: "s-dados", custom_fields: {},
          crm_pipelines: {
            name: "Pedidos",
            settings: { won_reasons: ["Renovação", "Expansão de contrato"], won_reason_required: true },
            is_archived: false,
            // Fora de ordem de propósito, e com uma arquivada no meio.
            etapas: [
              { id: "s-cancelado", name: "Cancelado", position: 3000, is_won: false, is_lost: true, is_archived: false },
              { id: "s-velha", name: "Etapa antiga", position: 1500, is_won: false, is_lost: false, is_archived: true },
              { id: "s-confirmado", name: "Pedido confirmado", position: "2000", is_won: false, is_lost: false, is_archived: false },
              { id: "s-dados", name: "Dados incompletos", position: 1000, is_won: false, is_lost: false, is_archived: false },
            ],
          },
          crm_stages: { name: "Dados incompletos" },
        },
      ],
    });
    vi.mocked(createClient).mockResolvedValue(banco as never);

    const { GET } = await import("@/app/api/v1/contacts/[id]/crm-summary/route");
    const res = await GET(new NextRequest(`http://x/api/v1/contacts/${CONTATO}/crm-summary`), {
      params: Promise.resolve({ id: CONTATO }),
    });
    const body = (await res.json()) as { data: { leads: Linha[] } };

    expect(res.status).toBe(200);
    const [lead] = body.data.leads;
    expect(lead?.stage_id).toBe("s-dados");
    expect(lead?.etapas_do_funil).toEqual([
      { id: "s-dados", name: "Dados incompletos", is_won: false, is_lost: false },
      { id: "s-confirmado", name: "Pedido confirmado", is_won: false, is_lost: false },
      { id: "s-cancelado", name: "Cancelado", is_won: false, is_lost: true },
    ]);
    // O painel não tem o quadro em cache: sem estes dois a janela do ganho
    // cairia em texto livre ou nem abriria (#5181, item 2).
    expect(lead?.won_reasons).toEqual(["Renovação", "Expansão de contrato"]);
    expect(lead?.won_reason_required).toBe(true);
    const select = banco.selects.join("|");
    expect(select).toContain("stage_id");
    expect(select).toContain("etapas:crm_stages!crm_stages_pipeline_id_fkey(id, name, position, is_won, is_lost, is_archived)");
  });
});

// ---- o seletor no painel da conversa ----

// O Select do Radix pede estas APIs do navegador, que o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

const get = vi.fn();
const post = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    patch: vi.fn(),
  },
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({ useDefaultPipeline: () => ({ data: null, isError: false }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({ useContactTagVocabulary: () => ({ data: [] }) }));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({ useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }) }));
// A seção de tarefas do painel (#4630) aparece em toda conversa com contato e tem
// testes próprios (tarefa-da-demanda-no-inbox, tarefas-da-demanda-no-painel).
vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useModulosLigados: () => [], useAuth: () => ({ user: { support: null } }) }));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));

const conversation = {
  id: "cv-1",
  organization_id: ORG,
  contact_id: CONTATO,
  tags: [],
  contacts: { id: CONTATO, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];

const ETAPAS = [
  { id: "s-dados", name: "Dados incompletos", is_won: false, is_lost: false },
  { id: "s-confirmado", name: "Pedido confirmado", is_won: false, is_lost: false },
  { id: "s-entregue", name: "Entregue", is_won: true, is_lost: false },
  { id: "s-cancelado", name: "Cancelado", is_won: false, is_lost: true },
];

function resumo(lead: Linha) {
  return {
    data: {
      leads: [
        {
          id: "l-1", title: "Pedido", status: "open", value_cents: null, currency: null,
          updated_at: "2026-09-26T12:00:00Z", pipeline_id: "p-1", custom_fields: {}, field_defs: [],
          funil_nome: "Pedidos", etapa_nome: "Dados incompletos",
          ...lead,
        },
      ],
      orders: [],
      activities: [],
      demandas: [],
    },
  };
}

function renderPainel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CRMSidePanel conversation={conversation} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue({ data: { updated_count: 1 } });
});

describe("painel da conversa — Etapa do funil", () => {
  it("move pelo mesmo caminho do quadro e relê o resumo", async () => {
    get.mockResolvedValue(resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS }));
    renderPainel();
    const user = userEvent.setup();

    const seletor = await screen.findByRole("combobox", { name: "Etapa do funil" });
    expect(seletor.textContent).toContain("Dados incompletos");

    await user.click(seletor);
    const opcoes = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(opcoes).toEqual(["Dados incompletos", "Pedido confirmado", "Entregue", "Cancelado"]);

    const leiturasAntes = get.mock.calls.length;
    await user.click(screen.getByRole("option", { name: "Pedido confirmado" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/bulk", {
        action: "move",
        lead_ids: ["l-1"],
        params: { stage_id: "s-confirmado" },
      }),
    );
    // A tela relê o resumo: seletor e "Funil · Etapa" dizem a etapa nova.
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(leiturasAntes));
  });

  it("etapa de ganho que exige motivo abre a janela e move com o motivo pelo /move", async () => {
    get.mockResolvedValue(
      resumo({
        stage_id: "s-dados",
        etapas_do_funil: ETAPAS,
        won_reasons: ["Renovação", "Expansão de contrato"],
        won_reason_required: true,
      }),
    );
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Entregue" }));

    // Não moveu: o funil exige o motivo, então a janela abre antes.
    expect(post).not.toHaveBeenCalled();
    expect(await screen.findByText("Escolha o motivo do ganho deste funil.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Renovação" })).toBeTruthy();

    const leiturasAntes = get.mock.calls.length;
    await user.click(screen.getByRole("radio", { name: "Expansão de contrato" }));
    await user.click(screen.getByRole("button", { name: "Confirmar ganho" }));

    // O caminho é o /move do quadro, não o /win (que só emite lead.won e
    // perderia lead.stage_changed) nem o bulk (que não aceita won_reason).
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/l-1/move", {
        stage_id: "s-entregue",
        expected_updated_at: "2026-09-26T12:00:00Z",
        won_reason: "Expansão de contrato",
      }),
    );
    expect(post).not.toHaveBeenCalledWith("/api/v1/leads/l-1/win", expect.anything());
    expect(post).not.toHaveBeenCalledWith("/api/v1/leads/bulk", expect.anything());
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(leiturasAntes));
  });

  it("negócio perdido pode virar ganho pela janela do motivo", async () => {
    get.mockResolvedValue(
      resumo({
        status: "lost",
        stage_id: "s-cancelado",
        etapas_do_funil: ETAPAS,
        won_reasons: ["Renovação"],
        won_reason_required: true,
      }),
    );
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Entregue" }));
    await user.click(await screen.findByRole("radio", { name: "Renovação" }));
    await user.click(screen.getByRole("button", { name: "Confirmar ganho" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/l-1/move", {
        stage_id: "s-entregue",
        expected_updated_at: "2026-09-26T12:00:00Z",
        won_reason: "Renovação",
      }),
    );
  });

  it("recusa do bulk por falta de motivo (faltando por negócio) relê o resumo e abre a janela", async () => {
    const { ApiError } = await import("@/lib/api/types");
    // O painel leu o resumo ANTES de o funil passar a exigir o motivo; só o
    // servidor sabe da regra nova, e é a recusa do /bulk que avisa.
    get.mockResolvedValue(
      resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS, won_reasons: ["Renovação"], won_reason_required: false }),
    );
    post.mockImplementationOnce(async () => {
      get.mockResolvedValue(
        resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS, won_reasons: ["Renovação"], won_reason_required: true }),
      );
      throw new ApiError(422, "required_fields_missing", {
        lead_ids: ["l-1"],
        faltando: { "l-1": [{ chave: "won_reason", rotulo: "Motivo do ganho" }] },
      }, "req-1", "Preencha os campos obrigatórios antes de continuar: Motivo do ganho.");
    });
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Entregue" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/bulk", expect.objectContaining({ action: "move" })),
    );
    expect(await screen.findByText("Escolha o motivo do ganho deste funil.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Renovação" })).toBeTruthy();
  });

  it("etapa de ganho SEM won_reason_required continua movendo direto pelo bulk", async () => {
    get.mockResolvedValue(
      resumo({
        stage_id: "s-dados",
        etapas_do_funil: ETAPAS,
        won_reasons: ["Renovação"],
        won_reason_required: false,
      }),
    );
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Entregue" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/bulk", {
        action: "move",
        lead_ids: ["l-1"],
        params: { stage_id: "s-entregue" },
      }),
    );
    // A janela só existe quando o funil exige o motivo.
    expect(screen.queryByText("Escolha o motivo do ganho deste funil.")).toBeNull();
  });

  it("won_reason_invalid mantém a janela, relê o resumo e deixa escolher o motivo novo", async () => {
    const inicial = resumo({
      stage_id: "s-dados",
      etapas_do_funil: ETAPAS,
      won_reasons: ["Renovação"],
      won_reason_required: true,
    });
    const atualizado = resumo({
      stage_id: "s-dados",
      etapas_do_funil: ETAPAS,
      won_reasons: ["Expansão de contrato"],
      won_reason_required: true,
    });
    // Antes do primeiro POST, o resumo é o INICIAL (com Renovação); depois da
    // recusa, a releitura traz a lista nova (Expansão). Amarrar em
    // `post.mock.calls` e não no número de GETs é o que não depende de quantas
    // vezes o painel montou.
    get.mockImplementation(async () => (post.mock.calls.length > 0 ? atualizado : inicial));
    post.mockRejectedValueOnce(
      new ApiError(
        422,
        "won_reason_invalid",
        undefined,
        "req-1",
        "Este motivo de ganho não está na lista do funil. Use um destes: Expansão de contrato.",
      ),
    );
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Entregue" }));
    await screen.findByText("Escolha o motivo do ganho deste funil.");
    await user.click(screen.getByRole("radio", { name: "Renovação" }));
    await user.click(screen.getByRole("button", { name: "Confirmar ganho" }));

    // A recusa do servidor aparece na caixa, com a lista que ele aceita agora.
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Use um destes: Expansão de contrato.");

    // O resumo foi relido: a opção velha some, a nova aparece e a escolha pode ser refeita.
    await waitFor(() => expect(screen.getByRole("radio", { name: "Expansão de contrato" })).toBeTruthy());
    expect(screen.queryByRole("radio", { name: "Renovação" })).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Expansão de contrato" }));
    await user.click(screen.getByRole("button", { name: "Confirmar ganho" }));

    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith("/api/v1/leads/l-1/move", {
        stage_id: "s-entregue",
        expected_updated_at: "2026-09-26T12:00:00Z",
        won_reason: "Expansão de contrato",
      }),
    );
  });

  it("escolher a etapa de perda abre o motivo do funil, perde com ele e relê o resumo", async () => {
    get.mockResolvedValue(
      resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS, motivos_de_perda: ["preço", "sumiu"] }),
    );
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Cancelado" }));

    // Não moveu: perder pede motivo. A janela traz os motivos DO FUNIL, não o padrão do produto.
    expect(post).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "preço" }));
    expect(screen.getByRole("button", { name: "sumiu" })).toBeTruthy();

    const leiturasAntes = get.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/leads/l-1/lose", { lost_reason: "preço" }),
    );
    expect(post).not.toHaveBeenCalledWith("/api/v1/leads/bulk", expect.anything());
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(leiturasAntes));
  });

  it("escolher a etapa em que o negócio já está não chama a rota", async () => {
    get.mockResolvedValue(resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS }));
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Dados incompletos" }));
    expect(post).not.toHaveBeenCalled();
  });

  it("recusa da rota (ex.: campos obrigatórios da etapa) não diz que atualizou", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.success).mockClear();
    post.mockRejectedValue(
      Object.assign(new Error("Preencha os campos obrigatórios antes de continuar: CPF."), {
        code: "required_fields_missing",
        status: 422,
      }),
    );
    get.mockResolvedValue(resumo({ stage_id: "s-dados", etapas_do_funil: ETAPAS }));
    renderPainel();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Etapa do funil" }));
    await user.click(await screen.findByRole("option", { name: "Pedido confirmado" }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Etapa do funil" })).not.toBeDisabled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: "Etapa do funil" }).textContent).toContain("Dados incompletos");
  });

  it("resposta sem as etapas do funil não desenha seletor vazio", async () => {
    get.mockResolvedValue(resumo({}));
    renderPainel();

    // Guarda de vacuidade: o bloco do negócio desenhou — o seletor é que não.
    await waitFor(() => expect(screen.getByTestId("inbox-campos-lead").textContent).toContain("Pedidos"));
    expect(screen.queryByTestId("inbox-etapa-do-negocio")).toBeNull();
  });
});
