// @vitest-environment node
/**
 * TOKEN E CONTATO PESSOAL, NAS ROTAS COM CONSULTA PRÓPRIA.
 *
 * Contato pessoal é lido só pela pessoa que o marcou, e token não é pessoa. O cliente do token e a
 * guarda por endereço cobrem quase toda rota (`lib/api/auth-dual-pessoal.test.ts`,
 * `cliente-sem-pessoal.test.ts`). Aqui estão as que consultam por outro caminho: função do banco, SQL
 * direto ou tabela fora do recorte. Cada uma tem o contato pessoal e, ao lado, o comum, que continua
 * respondendo como sempre: sem o segundo, uma rota que não devolve nada passaria.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE as cancelar, PATCH as alterar, POST as marcar } from "@/app/api/v1/agenda/agendamentos/route";
import { GET as enderecos } from "@/app/api/v1/agenda/enderecos/route";
import { GET as execucoesDoAgente } from "@/app/api/v1/ai/agents/[id]/runs/route";
import { PATCH as revisarRoteamento } from "@/app/api/v1/ai/routing-results/[id]/route";
import { GET as roteamentos } from "@/app/api/v1/ai/routing-results/route";
import { GET as tracos } from "@/app/api/v1/ai/turn-traces/route";
import { GET as auditoria } from "@/app/api/v1/audit/route";
import { GET as execucoesDaRegra } from "@/app/api/v1/automation-rules/[id]/runs/route";
import { GET as execucoes } from "@/app/api/v1/automation-rules/runs/route";
import { DELETE as tirarExclusao } from "@/app/api/v1/campaign-suppressions/[id]/route";
import { GET as exclusoes, POST as excluirDeCampanha } from "@/app/api/v1/campaign-suppressions/route";
import { GET as destinatarios } from "@/app/api/v1/campaigns/[id]/recipients/route";
import { GET as andamentoDoHistorico } from "@/app/api/v1/channel-sessions/[id]/historico/route";
import { POST as enriquecer } from "@/app/api/v1/companies/[id]/enrich/route";
import { GET as empresa } from "@/app/api/v1/companies/[id]/route";
import { PATCH as mudarVinculo } from "@/app/api/v1/company-people/[id]/route";
import { POST as vincular } from "@/app/api/v1/company-people/route";
import { PATCH as ligarPessoa } from "@/app/api/v1/contacts/[id]/person/route";
import { POST as dispensarDuplicata } from "@/app/api/v1/contacts/duplicates/dismiss/route";
import { POST as importarContatos } from "@/app/api/v1/contacts/import/route";
import { POST as marcarPessoal } from "@/app/api/v1/contacts/[id]/personal/route";
import { POST as juntar } from "@/app/api/v1/contacts/merge/route";
import { GET as historico } from "@/app/api/v1/conversations/[id]/messages/route";
import { listMessagesHandler } from "@/app/api/v1/messages/_handler";
import { GET as comanda } from "@/app/api/v1/financeiro/comandas/[id]/route";
import { GET as pendentes } from "@/app/api/v1/financeiro/comandas/pendentes/route";
import { GET as comandas } from "@/app/api/v1/financeiro/comandas/route";
import { GET as fidelidade } from "@/app/api/v1/financeiro/fidelidade/route";
import { GET as parcelas } from "@/app/api/v1/honorarios/contratos/[id]/parcelas/route";
import { GET as contratos } from "@/app/api/v1/honorarios/contratos/route";
import { GET as reservas } from "@/app/api/v1/hotelaria/reservas/route";
import { GET as importacao } from "@/app/api/v1/imports/[id]/route";
import { GET as importacoes, POST as importar } from "@/app/api/v1/imports/route";
import { GET as fichas } from "@/app/api/v1/modulos/[modulo]/[objeto]/route";
import { DELETE as desligarContato } from "@/app/api/v1/leads/[id]/contatos-relacionados/route";
import { GET as retomadas } from "@/app/api/v1/leads/reactivations/route";
import { GET as perdas } from "@/app/api/v1/metrics/lost/route";
import { GET as pessoa, PATCH as mudarPessoa } from "@/app/api/v1/people/[id]/route";
import { GET as pessoas } from "@/app/api/v1/people/route";
import { GET as quadro } from "@/app/api/v1/pipelines/[id]/board/route";
import { GET as prospeccao } from "@/app/api/v1/prospecting/route";
import { GET as atividades } from "@/app/api/v1/reports/activities/route";
import { GET as faturamento } from "@/app/api/v1/reports/financeiro/route";
import { marcarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import { testAgentVersion } from "@/lib/agent-engine/agent/sandbox";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { testarVersaoDoAgente, type PedidoDeTeste } from "@/lib/ai/agents/teste-da-versao";
import { requireRole } from "@/lib/auth/require-role";
import { dispensarParDeContatos } from "@/lib/contacts/dispensar-par";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { createAdminClient } from "@/lib/supabase/admin";
import type * as RouteHelpers from "@/lib/crm-b2b/route-helpers";
import { createClient } from "@/lib/supabase/server";
import type * as NomeDoAtendente from "@/lib/users/nome-do-atendente";

import { cadeiasForaDaOrganizacao, criarClienteAdminFalso } from "../helpers/cliente-admin-falso";

const consultaSql = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: vi.fn(() => true) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/mcp/auth", async (original) => ({
  ...(await original<typeof import("@/lib/mcp/auth")>()),
  validateBearerToken: vi.fn(),
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<typeof import("@/lib/organizacao/capacidades")>()),
  moduloDaEmpresaLigado: vi.fn(async () => true),
}));
vi.mock("@/lib/crm-b2b/route-helpers", async (original) => ({
  ...(await original<typeof RouteHelpers>()),
  seModuloB2bDesligado: vi.fn(async () => null),
}));
vi.mock("@/lib/kanban/empresa-no-card-ligada", () => ({ empresaNoCardLigada: vi.fn(async () => true) }));
vi.mock("@/lib/crm-b2b/enrich", () => ({ enrichCompanyFromBrasilApi: vi.fn(async () => ({ status: "failed" })) }));
vi.mock("@/lib/users/nome-do-atendente", async (original) => ({
  ...(await original<typeof NomeDoAtendente>()),
  nomesDosAtendentes: vi.fn(async (_org: string, ids: Iterable<string | null | undefined>) =>
    new Map([...ids].flatMap((i) => (i ? [[i, "Atendente"] as [string, string]] : []))),
  ),
}));
vi.mock("@/lib/contacts/dispensar-par", () => ({ dispensarParDeContatos: vi.fn() }));
vi.mock("@/lib/hotelaria/modulo", () => ({ hotelariaLigada: vi.fn(async () => true) }));
vi.mock("@/lib/modulos/dados/tabela", () => ({
  tabelaDoObjeto: vi.fn(async () => ({
    tabela: "mod_fichas",
    rotulo: { "pt-BR": "Fichas" },
    campos: [],
    refDoContato: "cliente_id",
  })),
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({ query: consultaSql }) }));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: () => ({}) }));
vi.mock("@/lib/agent-engine/agent/sandbox", () => ({ testAgentVersion: vi.fn() }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", async (original) => ({
  ...(await original<typeof import("@/app/api/v1/agenda/agendamentos/_handler")>()),
  marcarAgendamentoHandler: vi.fn(async () => ({ id: "marcado" })),
}));

const { validateBearerToken } = await import("@/lib/mcp/auth");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PESSOA = "c0000000-0000-4000-8000-000000000001";
const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PESSOAL = id(1);
const COMUM = id(2);
const OUTRO_COMUM = id(3);
const NEGOCIO_PESSOAL = id(4);
const NEGOCIO_COMUM = id(5);

const ONTEM = new Date(Date.now() - 86_400_000).toISOString();

type Linha = Record<string, unknown>;
let falso: ReturnType<typeof criarClienteAdminFalso>;

function semear(linhas: Record<string, Linha[]> = {}, rpc: Record<string, unknown> = {}): void {
  const daOrg = (lista: Linha[]) => lista.map((l) => ({ organization_id: ORG, created_at: ONTEM, ...l }));
  const todas: Record<string, Linha[]> = {
    contacts: [
      { id: PESSOAL, display_name: "Nome Reservado", is_personal: true, personal_owner_user_id: null },
      { id: COMUM, display_name: "Cliente", is_personal: false },
      { id: OUTRO_COMUM, display_name: "Outro cliente", is_personal: false },
    ],
    crm_leads: [
      { id: NEGOCIO_PESSOAL, contato_pessoal: true },
      { id: NEGOCIO_COMUM, contato_pessoal: false },
    ],
    ...linhas,
  };
  falso = criarClienteAdminFalso({
    orgDona: ORG,
    linhas: Object.fromEntries(Object.entries(todas).map(([tabela, lista]) => [tabela, daOrg(lista)])),
    rpc,
  });
}

/** Pedido com token; `sessao` faz o mesmo pedido como pessoa. */
function pedido(caminho: string, metodo = "GET", corpo?: unknown, sessao = false): NextRequest {
  return new NextRequest(`http://localhost/api/v1/${caminho}`, {
    method: metodo,
    headers: { "content-type": "application/json", ...(sessao ? {} : { authorization: "Bearer dsk_teste" }) },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
}
const params = <T>(valor: T) => ({ params: Promise.resolve(valor) });
const idsDe = (corpo: { data: Linha[] }, coluna = "id") => corpo.data.map((l) => l[coluna]);

beforeEach(() => {
  vi.clearAllMocks();
  semear();
  consultaSql.mockResolvedValue({ rows: [] });
  vi.mocked(createAdminClient).mockImplementation(() => falso.cliente as never);
  vi.mocked(createClient).mockImplementation(async () => falso.cliente as never);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, limit: 30 } as never);
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG,
    role: "admin",
    actor: { type: "api_token", id: "tok", role: "admin" },
    apiTokenId: "tok",
    scopes: ["mcp:read", "mcp:write", "config:read", "config:write"],
  } as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: PESSOA, idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  } as never);
});

describe("pessoaisEntre", () => {
  it("devolve só os pessoais, consulta na organização e em lotes, e ignora o que não é id", async () => {
    const muitos = Array.from({ length: 150 }, (_, i) => id(1000 + i));
    expect([...(await pessoaisEntre(ORG, "contacts", [null, undefined, COMUM, ...muitos, PESSOAL]))]).toEqual([PESSOAL]);
    expect(falso.cadeias).toHaveLength(2);
    expect(cadeiasForaDaOrganizacao(falso.cadeias, ORG)).toEqual([]);
  });

  it("sem id não consulta nada", async () => {
    expect((await pessoaisEntre(ORG, "contacts", [null])).size).toBe(0);
    expect(falso.cadeias).toEqual([]);
  });

  it("lança quando a leitura falha e quando a tabela não tem a marca", async () => {
    const quebrada = { select: () => quebrada, eq: () => quebrada, in: async () => ({ data: null, error: { message: "fora do ar" } }) };
    vi.mocked(createAdminClient).mockReturnValue({ from: () => quebrada } as never);
    await expect(pessoaisEntre(ORG, "contacts", [COMUM])).rejects.toThrow("fora do ar");
    await expect(pessoaisEntre(ORG, "calendar_appointments", [COMUM])).rejects.toThrow("fora do ar");
    await expect(pessoaisEntre(ORG, "messages", [COMUM])).rejects.toThrow("sem marca");
  });
});

describe("juntar contatos", () => {
  const pedir = (principal: string, secundario: string, sessao = false) =>
    juntar(pedido("contacts/merge", "POST", { primary_contact_id: principal, secondary_contact_ids: [secundario] }, sessao));
  const fundido = {
    fn_mesclar_contatos: { contato_id: COMUM, contatos_mesclados: [], repontado: {}, nao_repontado: {}, atividades_emitidas: 0 },
  };

  it.each([
    ["principal", PESSOAL, COMUM],
    ["absorvido", COMUM, PESSOAL],
  ])("pessoal como %s: 404 e a função do banco não é chamada", async (qual, principal, secundario) => {
    semear({}, fundido);
    const res = await pedir(principal, secundario);
    expect(res.status).toBe(404);
    const { error } = (await res.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe("not_found");
    expect(error.message).toContain(qual === "principal" ? "principal" : "Um dos contatos");
    expect(falso.rpcs).toEqual([]);
  });

  it("dois comuns, e a pessoa com a ficha dela, seguem para a função do banco", async () => {
    semear({}, fundido);
    expect((await pedir(COMUM, OUTRO_COMUM)).status).toBe(200);
    expect((await pedir(COMUM, PESSOAL, true)).status).toBe(200);
    expect(falso.rpcs.map((r) => r.nome)).toEqual(["fn_mesclar_contatos", "fn_mesclar_contatos"]);
  });
});

describe("desligar contato de um negócio", () => {
  const vinculo = (target_id: string) => ({
    lead_id: NEGOCIO_COMUM,
    target_kind: "contact",
    link_kind: "related",
    target_id,
  });
  const desligar = async (contato: string, sessao = false) => {
    const res = await desligarContato(
      pedido(`leads/${NEGOCIO_COMUM}/contatos-relacionados?contact_id=${contato}`, "DELETE", undefined, sessao),
      params({ id: NEGOCIO_COMUM }),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Linha }).data;
  };

  it("o pessoal responde como contato sem vínculo, e o vínculo fica; o comum e a pessoa desligam", async () => {
    semear({ crm_lead_links: [vinculo(PESSOAL), vinculo(COMUM)] });
    expect(await desligar(PESSOAL)).toEqual({ contact_id: PESSOAL, removido: false });
    expect(await desligar(OUTRO_COMUM)).toEqual({ contact_id: OUTRO_COMUM, removido: false });
    expect(await desligar(COMUM)).toEqual({ contact_id: COMUM, removido: true });
    expect(falso.linhas.crm_lead_links!.map((l) => l.target_id)).toEqual([PESSOAL]);
    expect(await desligar(PESSOAL, true)).toEqual({ contact_id: PESSOAL, removido: true });
  });
});

describe("agenda", () => {
  const compromisso = (n: number, contact_id: string | null) => ({
    id: id(n),
    contact_id,
    status: "cancelled",
    authority: "local",
    revision: 1,
    title: "Compromisso",
  });
  beforeEach(() =>
    semear({ calendar_appointments: [compromisso(21, PESSOAL), compromisso(22, COMUM), compromisso(23, null)] }),
  );

  it("marcar para contato pessoal responde 404, sem chamar o handler; para o comum, marca", async () => {
    const corpo = { event_type_id: id(9), starts_at: "2027-01-10T12:00:00Z" };
    const recusa = await marcar(pedido("agenda/agendamentos", "POST", { ...corpo, contact_id: PESSOAL }));
    expect(recusa.status).toBe(404);
    expect(marcarAgendamentoHandler).not.toHaveBeenCalled();

    expect((await marcar(pedido("agenda/agendamentos", "POST", { ...corpo, contact_id: COMUM }))).status).toBe(201);
    expect((await marcar(pedido("agenda/agendamentos", "POST", corpo))).status).toBe(201);
    expect((await marcar(pedido("agenda/agendamentos", "POST", { ...corpo, contact_id: PESSOAL }, true))).status).toBe(201);
  });

  it("marcar com conversa de contato pessoal responde como conversa inexistente; com a comum, marca", async () => {
    semear({
      conversations: [
        { id: id(31), contact_id: PESSOAL, contato_pessoal: true, contato_dono_pessoal: PESSOA },
        { id: id(32), contact_id: COMUM, contato_pessoal: false },
      ],
    });
    const pedir = (conversation_id: string, sessao = false) =>
      marcar(
        pedido(
          "agenda/agendamentos",
          "POST",
          { event_type_id: id(9), starts_at: "2027-01-10T12:00:00Z", conversation_id },
          sessao,
        ),
      );
    const [doPessoal, inexistente] = [await pedir(id(31)), await pedir(id(39))];
    expect([doPessoal.status, inexistente.status]).toEqual([404, 404]);
    expect(((await doPessoal.json()) as { error: Linha }).error.message).toBe(
      ((await inexistente.json()) as { error: Linha }).error.message,
    );
    expect(marcarAgendamentoHandler).not.toHaveBeenCalled();
    expect((await pedir(id(32))).status).toBe(201);
    expect((await pedir(id(31), true)).status).toBe(201);
  });

  it("alterar e cancelar o de contato pessoal respondem como compromisso inexistente", async () => {
    const mudar = (n: number) => alterar(pedido("agenda/agendamentos", "PATCH", { id: id(n), title: "Novo" }));
    const desmarcar = (n: number) =>
      cancelar(pedido("agenda/agendamentos", "DELETE", { id: id(n), reason: "não vem mais" }));

    for (const pedir of [mudar, desmarcar]) {
      const [doPessoal, inexistente] = [await pedir(21), await pedir(99)];
      expect(doPessoal.status).toBe(404);
      expect(((await doPessoal.json()) as { error: Linha }).error.message).toBe(
        ((await inexistente.json()) as { error: Linha }).error.message,
      );
    }
    // Já cancelados: cancelar de novo devolve o estado (200), e alterar recusa por isso (422).
    expect((await desmarcar(22)).status).toBe(200);
    expect((await desmarcar(23)).status).toBe(200);
    expect((await mudar(22)).status).toBe(422);
  });
});

describe("histórico da conversa", () => {
  const CONVERSA_PESSOAL = id(81);
  const CONVERSA_COMUM = id(82);
  const mensagem = (n: number, conversation_id: string) => ({ id: id(n), conversation_id, body: `texto ${n}`, sent_at: ONTEM });
  const comum = { id: CONVERSA_COMUM, contact_id: COMUM, contato_pessoal: false };
  const messages = [mensagem(83, CONVERSA_PESSOAL), mensagem(84, CONVERSA_COMUM)];
  let recortado: typeof falso;
  beforeEach(() => {
    // O cliente do token não traz a conversa nem o contato pessoal (`cliente-sem-pessoal.test.ts`); as
    // mensagens, que não têm a marca, ele traz.
    semear({ contacts: [{ id: COMUM, is_personal: false }], conversations: [comum], messages });
    recortado = falso;
    semear({ conversations: [{ id: CONVERSA_PESSOAL, contact_id: PESSOAL, contato_pessoal: true }, comum], messages });
    vi.mocked(createAdminClient).mockImplementation(
      (opcoes?: { semPessoal?: boolean }) => (opcoes?.semPessoal ? recortado : falso).cliente as never,
    );
  });
  const ler = (conversa: string) =>
    historico(pedido(`conversations/${conversa}/messages`), params({ id: conversa }));

  it("a de contato pessoal responde como a inexistente, sem ler as mensagens; a comum responde 200", async () => {
    const pessoal = await ler(CONVERSA_PESSOAL);
    expect(pessoal.status).toBe(404);
    expect(recortado.cadeias.filter((c) => c.tabela === "messages")).toEqual([]);
    expect((await ler(id(89))).status).toBe(404);
    const resposta = await ler(CONVERSA_COMUM);
    expect(resposta.status).toBe(200);
    expect(idsDe(await resposta.json())).toEqual([id(84)]);
  });

  it("quem chama sem pedir a confirmação recebe lista vazia, e não as mensagens", async () => {
    const ctx = { organization_id: ORG, actor: { type: "api_token", id: "tok", role: "admin" }, requestId: "r" } as never;
    const pagina = await listMessagesHandler(recortado.cliente as never, ctx, CONVERSA_PESSOAL, { limit: 10 } as never);
    expect(pagina).toEqual({ messages: [], cursor: null, has_more: false });
    const daComum = await listMessagesHandler(recortado.cliente as never, ctx, CONVERSA_COMUM, { limit: 10 } as never);
    expect(daComum.messages).toHaveLength(1);
  });
});

describe("histórico da conversa, pela sessão", () => {
  const CONVERSA = id(85);
  const ler = (cliente: unknown) =>
    listMessagesHandler(
      cliente as never,
      { organization_id: ORG, actor: { type: "user", id: PESSOA }, requestId: "req" },
      CONVERSA,
      { limit: 50 },
      { confirmarConversa: true },
    );
  const banco = (conversa: Linha | null) => {
    // A ficha do contato não está à vista de quem pede: não há linha em `contacts`.
    semear({
      contacts: [],
      conversations: conversa ? [{ id: CONVERSA, contact_id: COMUM, ...conversa }] : [],
      messages: [{ id: id(86), conversation_id: CONVERSA, body: "oi", sent_at: ONTEM }],
    });
    return falso.cliente;
  };
  const NAO_EXISTE = { status: 404, code: "not_found" };

  it("quem alcança a conversa lê, mesmo sem enxergar a ficha; a pessoal é de quem a marcou", async () => {
    expect((await ler(banco({ contato_pessoal: false }))).messages.map((m) => m.id)).toEqual([id(86)]);
    expect((await ler(banco({ contato_pessoal: true, contato_dono_pessoal: PESSOA }))).messages).toHaveLength(1);
    await expect(ler(banco({ contato_pessoal: true, contato_dono_pessoal: id(87) }))).rejects.toMatchObject(NAO_EXISTE);
    await expect(ler(banco(null))).rejects.toMatchObject(NAO_EXISTE);
  });

  it("falha ao ler a conversa responde 500", async () => {
    const quebrada = {
      select: () => quebrada,
      eq: () => quebrada,
      limit: async () => ({ data: null, error: { message: "fora do ar" } }),
    };
    await expect(ler({ from: () => quebrada })).rejects.toMatchObject({ status: 500 });
  });
});

describe("saldo de fidelidade", () => {
  it("o de contato pessoal responde sem movimento e sem consultar o saldo; o comum e a pessoa recebem o deles", async () => {
    semear(
      { loyalty_ledger: [{ id: id(91), contact_id: PESSOAL, points: 5 }, { id: id(92), contact_id: COMUM, points: 5 }] },
      { fn_saldo_de_fidelidade: () => ({ data: 5 }) },
    );
    const ler = async (contato: string) =>
      ((await (await fidelidade(pedido(`financeiro/fidelidade?contact_id=${contato}`))).json()) as { data: Linha }).data;
    expect(await ler(PESSOAL)).toEqual({ contact_id: PESSOAL, saldo: 0, extrato: [] });
    expect(falso.rpcs).toEqual([]);
    expect(await ler(COMUM)).toMatchObject({ saldo: 5, extrato: [{ id: id(92) }] });
  });
});

describe("endereços da agenda", () => {
  it("o endereço do compromisso de contato pessoal não sai para o token; para a pessoa, sai", async () => {
    semear({
      calendar_locations: [],
      calendar_event_types: [],
      calendar_appointments: [
        { id: id(95), contact_id: PESSOAL, location_details: "Rua Reservada, 1", starts_at: ONTEM },
        { id: id(96), contact_id: COMUM, location_details: "Rua Comum, 2", starts_at: ONTEM },
        { id: id(97), contact_id: null, location_details: "Rua Livre, 3", starts_at: ONTEM },
      ],
    });
    const ler = async (sessao: boolean) =>
      JSON.stringify(await (await enderecos(pedido("agenda/enderecos", "GET", undefined, sessao))).json());
    const doToken = await ler(false);
    expect(doToken).toContain("Rua Comum");
    expect(doToken).toContain("Rua Livre");
    expect(doToken).not.toContain("Rua Reservada");
    expect(await ler(true)).toContain("Rua Reservada");
  });
});

describe("auditoria", () => {
  const linha = (n: number, resource_type: string, resource_id: string | null, metadata: Linha | null) => ({
    id: id(n),
    action: "x",
    resource_type,
    resource_id,
    metadata,
  });

  it("a linha de contato pessoal fica, sem o detalhe; a do comum sai inteira", async () => {
    semear({
      demandas: [{ id: id(30), contato_pessoal: true }],
      calendar_appointments: [{ id: id(61), contact_id: PESSOAL }, { id: id(62), contact_id: COMUM }],
      api_audit_log: [
        linha(31, "contact", PESSOAL, { old_name: "Nome Reservado" }),
        linha(32, "crm_lead", NEGOCIO_PESSOAL, { title: "Negócio" }),
        linha(33, "message", id(70), { contact_id: PESSOAL.toUpperCase() }),
        linha(34, "demanda", id(30), { assunto: "x" }),
        linha(35, "contact", COMUM, { old_name: "Cliente" }),
        linha(36, "organization", "sem-uuid", { contact_id: 7 }),
        linha(37, "contact", null, null),
        linha(38, "calendar_appointment", id(61), { reason: "Motivo" }),
        linha(39, "sale", id(71), { appointment_id: id(61) }),
        linha(40, "calendar_appointment", id(62), { reason: "Motivo" }),
        linha(41, "voice_call", id(72), { to_number: "5511" }),
        linha(42, "tipo_que_ainda_nao_existe", id(73), { nota: "x" }),
        linha(43, "organization", ORG, { ligado: true }),
      ],
    });
    const corpo = (await (await auditoria(pedido("audit"))).json()) as { data: Linha[] };
    expect(corpo.data.map((l) => [l.id, l.metadata])).toEqual([
      [id(31), null],
      [id(32), null],
      [id(33), null],
      [id(34), null],
      [id(35), { old_name: "Cliente" }],
      [id(36), { contact_id: 7 }],
      [id(37), null],
      [id(38), null],
      [id(39), null],
      [id(40), { reason: "Motivo" }],
      [id(41), null],
      [id(42), null],
      [id(43), { ligado: true }],
    ]);
    expect(cadeiasForaDaOrganizacao(falso.cadeias, ORG)).toEqual([]);

    const daPessoa = (await (await auditoria(pedido("audit", "GET", undefined, true))).json()) as { data: Linha[] };
    expect(daPessoa.data[0]!.metadata).toEqual({ old_name: "Nome Reservado" });
  });
});

describe("auditoria: todo alvo da linha precisa existir e ser comum", () => {
  const APAGADO = id(79);
  const linhas: Array<[resource_type: string, resource_id: string, metadata: Linha, sai: boolean]> = [
    ["crm_lead", APAGADO, { title: "Negócio" }, false],
    ["contact", APAGADO, { old_name: "Nome" }, false],
    ["crm_lead", NEGOCIO_COMUM, { title: "Negócio", contact_id: APAGADO }, false],
    ["contact", COMUM, { merged_contact_ids: [PESSOAL] }, false],
    ["contact", COMUM, { candidates: [COMUM, PESSOAL] }, false],
    ["crm_lead", NEGOCIO_COMUM, { lead_ids: [NEGOCIO_COMUM, NEGOCIO_PESSOAL] }, false],
    // O mesmo id existe em `contacts`; a linha fala de um negócio que não existe.
    ["crm_lead", COMUM, { title: "Negócio" }, false],
    ["crm_lead", NEGOCIO_COMUM, { title: "Negócio", contact_id: COMUM }, true],
    ["contact", COMUM, { merged_contact_ids: [OUTRO_COMUM] }, true],
    ["campaign", id(78), { status: "sent" }, true],
  ];

  it("alvo apagado, pessoal ou dentro de lista tira o detalhe; com todos comuns ele sai", async () => {
    semear({
      api_audit_log: linhas.map(([resource_type, resource_id, metadata], i) => ({
        id: id(200 + i),
        action: "x",
        resource_type,
        resource_id,
        metadata,
      })),
    });
    const ler = async (sessao: boolean) =>
      ((await (await auditoria(pedido("audit", "GET", undefined, sessao))).json()) as { data: Linha[] }).data.map(
        (l) => l.metadata,
      );
    expect(await ler(false)).toEqual(linhas.map(([, , metadata, sai]) => (sai ? metadata : null)));
    expect(await ler(true)).toEqual(linhas.map(([, , metadata]) => metadata));
  });
});

describe("importação", () => {
  const LOTE = id(300);
  const PESSOA_DO_PESSOAL = id(301);
  const linha = (n: number, status: string, vinculo: Linha = {}) => ({
    id: id(300 + n),
    batch_id: LOTE,
    row_number: n,
    status,
    contact_id: null,
    person_id: null,
    raw_data: { nome: `Linha ${n}` },
    normalized_data: { phone: `${n}` },
    ...vinculo,
  });
  const semearLote = () =>
    semear({
      contacts: [
        { id: PESSOAL, is_personal: true, person_id: PESSOA_DO_PESSOAL },
        { id: COMUM, is_personal: false, person_id: id(399) },
      ],
      import_batches: [
        { id: LOTE, total_rows: 6, processed_rows: 6, successful_rows: 3, failed_rows: 1, conflict_rows: 2 },
        { id: id(398), total_rows: 4, processed_rows: 4, successful_rows: 4, failed_rows: 0, conflict_rows: 0 },
      ],
      import_rows: [
        linha(2, "success", { contact_id: PESSOAL }),
        linha(3, "success", { contact_id: COMUM, person_id: id(399) }),
        linha(4, "conflict", { person_id: PESSOA_DO_PESSOAL }),
        linha(5, "conflict"),
        linha(6, "failed"),
        linha(7, "success", { contact_id: COMUM }),
      ],
    });
  const ler = async (consulta = "", sessao = false) =>
    (await (
      await importacao(pedido(`imports/${LOTE}${consulta}`, "GET", undefined, sessao), params({ id: LOTE }))
    ).json()) as { data: { batch: Linha; rows: Linha[] }; meta?: { total: number } };

  it("a linha de contato pessoal não sai, pela ficha nem pela pessoa, e as contagens acompanham", async () => {
    semearLote();
    const { data } = await ler();
    expect(data.rows.map((l) => l.row_number)).toEqual([3, 5, 6, 7]);
    expect(data.batch).toMatchObject({ total_rows: 4, processed_rows: 4, successful_rows: 2, failed_rows: 1, conflict_rows: 1 });

    const pagina = await ler("?page=1&limit=2");
    expect(pagina.data.rows.map((l) => l.row_number)).toEqual([3, 5]);
    expect(pagina.meta!.total).toBe(4);
    expect((await ler("?page=2&limit=2")).data.rows.map((l) => l.row_number)).toEqual([6, 7]);

    const lotes = (await (await importacoes(pedido("imports"))).json()) as { data: Linha[] };
    expect(lotes.data.map((l) => l.total_rows)).toEqual([4, 4]);
    expect(cadeiasForaDaOrganizacao(falso.cadeias, ORG)).toEqual([]);

    const daPessoa = await ler("", true);
    expect(daPessoa.data.rows).toHaveLength(6);
    expect(daPessoa.data.batch.total_rows).toBe(6);
    const lotesDaPessoa = (await (await importacoes(pedido("imports", "GET", undefined, true))).json()) as { data: Linha[] };
    expect(lotesDaPessoa.data.map((l) => l.total_rows)).toEqual([6, 4]);
  });

  it("a linha que ficou de fora por já existir ficha sai sem os dados; a de ficha comum sai com eles", async () => {
    semearLote();
    const dados = (r: { data: { rows: Linha[] } }) =>
      Object.fromEntries(r.data.rows.map((l) => [String(l.row_number), [l.raw_data, l.normalized_data]]));
    const doToken = dados(await ler());
    expect(doToken["5"]).toEqual([null, null]);
    expect(doToken["3"]).toEqual([{ nome: "Linha 3" }, { phone: "3" }]);
    expect(doToken["7"]).toEqual([{ nome: "Linha 7" }, { phone: "7" }]);
    expect(dados(await ler("", true))["5"]).toEqual([{ nome: "Linha 5" }, { phone: "5" }]);
  });

  it("sem ficha ligada, a linha da planilha não sai, e os dados saem só na linha só de empresa", async () => {
    const soEmpresa = { person_name: "", phone: "", email: "", company_name: "Empresa" };
    semear({
      import_batches: [{ id: LOTE, total_rows: 5 }],
      import_rows: [
        linha(2, "success"),
        linha(3, "failed", { normalized_data: { phone: "", email: "a@exemplo.com" } }),
        linha(4, "success", { normalized_data: null }),
        linha(5, "success", { normalized_data: soEmpresa }),
        linha(6, "success", { contact_id: COMUM }),
        linha(7, "success", { person_id: id(399), normalized_data: { ...soEmpresa, person_name: "Fulana" } }),
      ],
    });
    const { data } = await ler();
    expect(data.rows.map((l) => [l.row_number, l.raw_data, l.normalized_data])).toEqual([
      [2, null, null],
      [3, null, null],
      [4, null, null],
      [5, null, soEmpresa],
      [6, { nome: "Linha 6" }, { phone: "6" }],
      [7, null, null],
    ]);
    const daPessoa = (await ler("", true)).data.rows;
    expect(daPessoa.map((l) => l.raw_data)).toEqual([2, 3, 4, 5, 6, 7].map((n) => ({ nome: `Linha ${n}` })));
    expect(daPessoa[5]!.normalized_data).toMatchObject({ person_name: "Fulana" });
  });

  const formulario = (campos: Record<string, string>, csv: string) => {
    const form = new FormData();
    form.set("file", new File([csv], "contatos.csv", { type: "text/csv" }));
    for (const [nome, valor] of Object.entries(campos)) form.set(nome, valor);
    return form;
  };
  const enviar = (caminho: string, form: FormData, sessao = false) =>
    new NextRequest(`http://localhost/api/v1/${caminho}`, {
      method: "POST",
      headers: sessao ? {} : { authorization: "Bearer dsk_teste" },
      body: form,
    });
  const FICHAS = [
    { id: PESSOAL, is_personal: true, display_name: "Nome Reservado", phone_number: "+5511987650001", email: null, email_normalized: null, carteira_user_id: id(310), tags: ["antiga"], is_anonymized: false },
    { id: COMUM, is_personal: false, display_name: "Cliente", phone_number: "+5511987650002", email: null, email_normalized: null, carteira_user_id: id(311), tags: ["antiga"], is_anonymized: false },
  ];

  it("a prévia reconhece a ficha pessoal sem dizer o nome dela nem o de quem a tem", async () => {
    const previa = async (sessao: boolean) => {
      semear({ contacts: FICHAS, contact_phones: [], companies: [] });
      const form = formulario({ previa: "true" }, "nome,telefone\nA,11987650001\nB,11987650002\n");
      const res = await importar(enviar("imports", form, sessao));
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { linhas_fora: Linha[] } }).data.linhas_fora.map((l) => [
        l.status,
        l.existente_nome,
        l.de_quem,
      ]);
    };
    expect(await previa(false)).toEqual([["ja_existe", null, null], ["ja_existe", "Cliente", "Atendente"]]);
    expect(await previa(true)).toEqual([["ja_existe", "Nome Reservado", "Atendente"], ["ja_existe", "Cliente", "Atendente"]]);
  });

  it("acrescentar etiquetas não altera a ficha pessoal, que conta como duplicada pulada", async () => {
    const importarComEtiqueta = async (sessao: boolean) => {
      semear({ contacts: FICHAS, contact_phones: [], event_log: [] });
      const form = formulario(
        { acrescentar_etiquetas: "true" },
        "nome,telefone,tags\nA,11987650001,nova\nB,11987650002,nova\n",
      );
      const res = await importarContatos(enviar("contacts/import", form, sessao));
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as { data: Linha };
      return { data, etiquetas: falso.linhas.contacts!.map((c) => c.tags) };
    };
    const doToken = await importarComEtiqueta(false);
    expect(doToken.etiquetas).toEqual([["antiga"], ["antiga", "nova"]]);
    expect(doToken.data).toMatchObject({ skipped_duplicates: 1, tagged_existing: 1 });
    expect((await importarComEtiqueta(true)).etiquetas).toEqual([["antiga", "nova"], ["antiga", "nova"]]);
  });
});

describe("enriquecer empresa", () => {
  it("por token, a resposta é lida pelo cliente que não traz contato pessoal", async () => {
    const EMPRESA = id(320);
    const [doPessoal, doComum] = [
      { id: PESSOAL, person_id: id(321), display_name: "Nome Reservado", is_personal: true, is_anonymized: false },
      { id: COMUM, person_id: id(321), display_name: "Cliente", is_personal: false, is_anonymized: false },
    ];
    const daEmpresa = {
      companies: [{ id: EMPRESA, trade_name: "Empresa" }],
      company_people: [{ id: id(322), company_id: EMPRESA, person_id: id(321) }],
      people: [{ id: id(321), full_name: "Pessoa" }],
    };
    semear({ ...daEmpresa, contacts: [doComum] });
    const recortado = falso;
    semear({ ...daEmpresa, contacts: [doPessoal, doComum] });
    vi.mocked(createAdminClient).mockImplementation(
      (opcoes?: { semPessoal?: boolean }) => (opcoes?.semPessoal ? recortado : falso).cliente as never,
    );
    const contatos = async (sessao: boolean) => {
      const res = await enriquecer(pedido(`companies/${EMPRESA}/enrich`, "POST", undefined, sessao), params({ id: EMPRESA }));
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { contacts: Linha[] } }).data.contacts.map((c) => c.id);
    };
    expect(await contatos(false)).toEqual([COMUM]);
    expect(await contatos(true)).toEqual([PESSOAL, COMUM]);
  });
});

describe("execuções de automação", () => {
  const REGRA = id(400);
  const execucao = (n: number, campos: Linha) => ({
    id: id(400 + n),
    rule_id: REGRA,
    contact_id: null,
    event_id: null,
    actions_result: [],
    ...campos,
  });

  it("as de contato pessoal não saem para o token, pelo contato, pelo negócio ou pelo evento", async () => {
    semear({
      automation_rules: [{ id: REGRA, name: "Regra" }],
      event_log: [
        { id: id(451), entity_kind: "crm_lead", entity_id: NEGOCIO_PESSOAL, payload: {} },
        { id: id(452), entity_kind: "message", entity_id: id(453), payload: { contact_id: PESSOAL } },
        { id: id(454), entity_kind: "crm_lead", entity_id: NEGOCIO_COMUM, payload: { contact_id: COMUM } },
      ],
      automation_rule_runs: [
        execucao(1, { contact_id: PESSOAL }),
        execucao(2, { contact_id: COMUM }),
        execucao(3, { actions_result: [{ type: "x", detail: { lead_id: NEGOCIO_PESSOAL, data: "2027-01-10" } }] }),
        execucao(4, { actions_result: [{ type: "x", detail: { lead_id: NEGOCIO_COMUM, data: "2027-01-10" } }] }),
        execucao(5, { actions_result: [{ type: "x", detail: { alvo: "contacts", alvo_id: PESSOAL } }] }),
        execucao(6, { event_id: id(451) }),
        execucao(7, { event_id: id(452) }),
        execucao(8, { event_id: id(454) }),
        execucao(9, {}),
      ],
    });
    const comuns = [2, 4, 8, 9].map((n) => id(400 + n));
    const daRegra = (sessao = false) =>
      execucoesDaRegra(pedido(`automation-rules/${REGRA}/runs`, "GET", undefined, sessao), params({ id: REGRA }));
    const daEmpresa = (sessao = false) => execucoes(pedido("automation-rules/runs", "GET", undefined, sessao));
    expect(idsDe(await (await daRegra()).json())).toEqual(comuns);
    expect(idsDe(await (await daEmpresa()).json())).toEqual(comuns);
    expect(cadeiasForaDaOrganizacao(falso.cadeias, ORG)).toEqual([]);
    expect(idsDe(await (await daRegra(true)).json())).toHaveLength(9);
    expect(idsDe(await (await daEmpresa(true)).json())).toHaveLength(9);
  });

  it("o resultado só sai com o contato conhecido e todos os citados existentes e comuns", async () => {
    const APAGADO = id(79);
    const feito = (detail: Linha = {}) => ({ actions_result: [{ type: "x", detail: { texto_gerado: "Olá", ...detail } }], error: "motivo" });
    const casos: Array<[campos: Linha, resposta: "inteira" | "sem resultado" | "fora"]> = [
      [{ contact_id: COMUM, ...feito() }, "inteira"],
      [{ contact_id: COMUM, ...feito({ moved: NEGOCIO_COMUM }) }, "inteira"],
      [{ event_id: id(451), ...feito() }, "inteira"],
      // O contato do evento não existe mais, e o negócio dele ficou.
      [{ event_id: id(452), ...feito() }, "sem resultado"],
      [feito({ moved: NEGOCIO_COMUM }), "sem resultado"],
      [feito({ message_id: id(453) }), "sem resultado"],
      ...["moved", "created", "transferido", "origem", "ja_na_etapa", "criado", "ja_existia"].flatMap(
        (chave): typeof casos => [
          [{ contact_id: COMUM, ...feito({ [chave]: APAGADO }) }, "sem resultado"],
          [{ contact_id: COMUM, ...feito({ [chave]: NEGOCIO_PESSOAL }) }, "fora"],
        ],
      ),
    ];
    semear({
      automation_rules: [{ id: REGRA, name: "Regra" }],
      event_log: [
        { id: id(451), entity_kind: "contact", entity_id: COMUM, payload: {} },
        { id: id(452), entity_kind: "crm_lead", entity_id: NEGOCIO_COMUM, payload: { contact_id: APAGADO } },
      ],
      automation_rule_runs: casos.map(([campos], i) => execucao(1 + i, campos)),
    });
    const resumo = (corpo: { data: Linha[] }) =>
      corpo.data.map((l) => [l.id, l.actions_result === null && l.error === null ? "sem resultado" : "inteira"]);
    const esperado = casos.flatMap(([, resposta], i) => (resposta === "fora" ? [] : [[id(401 + i), resposta]]));
    const daRegra = await execucoesDaRegra(pedido(`automation-rules/${REGRA}/runs`), params({ id: REGRA }));
    expect(resumo(await daRegra.json())).toEqual(esperado);
    expect(resumo(await (await execucoes(pedido("automation-rules/runs"))).json())).toEqual(esperado);
    const daPessoa = await execucoes(pedido("automation-rules/runs", "GET", undefined, true));
    expect(resumo(await daPessoa.json())).toEqual(casos.map((_, i) => [id(401 + i), "inteira"]));
  });
});

describe("relatório de atividades", () => {
  it("a lista não traz a atividade de contato pessoal, e o total não muda", async () => {
    const item = (n: number, contact_id: string) => ({ id: id(n), type: "note", performed_at: ONTEM, contact_id });
    semear(
      { crm_lead_activities: [{ id: id(41), contato_pessoal: true }, { id: id(42), contato_pessoal: false }] },
      {
        fn_activity_report: () => ({
          data: { total: 2, by_actor: [], by_type: [], daily: [], items: [item(41, PESSOAL), item(42, COMUM)], items_truncated: false },
        }),
      },
    );
    const ler = async (sessao: boolean) =>
      ((await (await atividades(pedido("reports/activities", "GET", undefined, sessao))).json()) as {
        data: { total: number; atividades: Linha[] };
      }).data;
    const doToken = await ler(false);
    expect(doToken.atividades.map((a) => a.id)).toEqual([id(42)]);
    expect(doToken.total).toBe(2);
    expect((await ler(true)).atividades).toHaveLength(2);
  });
});

describe("comandas", () => {
  const venda = (n: number, contact_id: string | null, appointment_id: string | null = null) => ({ id: id(n), contact_id, appointment_id, status: "finalized", total_cents: 10 });
  beforeEach(() =>
    semear({
      sales: [venda(51, PESSOAL), venda(52, COMUM), venda(53, null), venda(54, null, id(63)), venda(55, null, id(64))],
      sale_items: [],
      calendar_event_types: [],
      // 61 e 62 esperam comanda; 63 e 64 já têm a delas (54 e 55).
      calendar_appointments: [61, 62, 63, 64].map((n) => ({
        id: id(n),
        contact_id: n % 2 ? PESSOAL : COMUM,
        service_block: false,
        status: "completed",
        starts_at: ONTEM,
      })),
    }),
  );

  it("a lista e a página não trazem a de contato pessoal; o total da página é o da empresa", async () => {
    expect(idsDe(await (await comandas(pedido("financeiro/comandas"))).json())).toEqual([id(52), id(53), id(55)]);
    const pagina = (await (await comandas(pedido("financeiro/comandas?page=1&per_page=20"))).json()) as {
      data: Linha[];
      meta: { total: number };
    };
    expect(idsDe(pagina)).toEqual([id(52), id(53), id(55)]);
    expect(pagina.meta.total).toBe(5);
    expect(idsDe(await (await comandas(pedido("financeiro/comandas", "GET", undefined, true))).json())).toHaveLength(5);
  });

  it("o detalhe da de contato pessoal responde 404; as outras, 200", async () => {
    const ler = (n: number) => comanda(pedido(`financeiro/comandas/${id(n)}`), params({ id: id(n) }));
    expect((await ler(51)).status).toBe(404);
    expect((await ler(52)).status).toBe(200);
    expect((await ler(53)).status).toBe(200);
    expect((await ler(54)).status).toBe(404);
    expect((await ler(55)).status).toBe(200);
  });

  it("os atendimentos sem comanda não trazem o de contato pessoal", async () => {
    const corpo = await (await pendentes(pedido("financeiro/comandas/pendentes"))).json();
    expect(idsDe(corpo, "appointment_id")).toEqual([id(62)]);
  });
});

describe("módulos", () => {
  it("as reservas saem sem as de contato ou negócio pessoal, e o cursor é o da página lida", async () => {
    const reserva = (n: number, contact_id: string | null, lead_id: string | null) => ({
      id: id(n),
      contact_id,
      lead_id,
      chegada: "2027-01-10",
      propriedade_id: id(80),
    });
    semear({
      hotelaria_propriedades: [{ id: id(80), nome: "Hotel" }],
      hotelaria_reservas: [
        reserva(81, COMUM, NEGOCIO_COMUM),
        reserva(82, null, NEGOCIO_PESSOAL),
        reserva(83, PESSOAL, null),
        reserva(84, null, null),
      ],
    });
    const tudo = (await (await reservas(pedido("hotelaria/reservas"))).json()) as { data: Linha[] };
    expect(idsDe(tudo)).toEqual([id(81), id(84)]);

    const pagina = (await (await reservas(pedido("hotelaria/reservas?limit=2"))).json()) as {
      data: Linha[];
      meta: { cursor: string; has_more: boolean };
    };
    expect(idsDe(pagina)).toEqual([id(81)]);
    expect(pagina.meta.has_more).toBe(true);
    expect(Buffer.from(pagina.meta.cursor, "base64url").toString()).toContain(id(82));

    // Pedir pelo contato: o pessoal responde como contato sem reserva, e o comum traz a dele.
    const doContato = async (contato: string, sessao = false) =>
      (await (
        await reservas(pedido(`hotelaria/reservas?contato_id=${contato}&limit=1`, "GET", undefined, sessao))
      ).json()) as { data: Linha[]; meta: unknown };
    semear({
      hotelaria_propriedades: [{ id: id(80), nome: "Hotel" }],
      hotelaria_reservas: [reserva(85, PESSOAL, null), reserva(86, PESSOAL, null), reserva(87, COMUM, null)],
    });
    const doPessoal = await doContato(PESSOAL);
    expect(doPessoal.data).toEqual([]);
    expect(doPessoal.meta).toMatchObject({ cursor: null, has_more: false });
    expect(doPessoal.meta).toEqual((await doContato(id(99))).meta);
    expect(idsDe(await doContato(COMUM))).toEqual([id(87)]);
    expect(idsDe(await doContato(PESSOAL, true))).toEqual([id(85)]);
  });

  it("as fichas de um módulo saem sem as ligadas a contato pessoal", async () => {
    semear({ mod_fichas: [{ id: id(91), cliente_id: PESSOAL }, { id: id(92), cliente_id: COMUM }, { id: id(93), cliente_id: null }] });
    const ler = async (sessao: boolean) =>
      ((await (
        await fichas(pedido("modulos/m1/fichas", "GET", undefined, sessao), params({ modulo: "m1", objeto: "fichas" }))
      ).json()) as { data: { fichas: Linha[] } }).data.fichas.map((f) => f.id);
    expect(await ler(false)).toEqual([id(92), id(93)]);
    expect(await ler(true)).toHaveLength(3);
  });

  it("a reserva sem contato ligado vem sem as observações", async () => {
    const reserva = (n: number, contact_id: string | null) => ({ id: id(n), contact_id, lead_id: null, chegada: "2027-01-10", propriedade_id: id(80), observacoes: "Berço" });
    semear({ hotelaria_propriedades: [{ id: id(80), nome: "Hotel" }], hotelaria_reservas: [reserva(81, COMUM), reserva(82, null)] });
    const ler = async (sessao: boolean) =>
      ((await (await reservas(pedido("hotelaria/reservas", "GET", undefined, sessao))).json()) as { data: Linha[] }).data.map(
        (r) => r.observacoes,
      );
    expect(await ler(false)).toEqual(["Berço", null]);
    expect(await ler(true)).toEqual(["Berço", "Berço"]);
  });
});

describe("prospecção", () => {
  it("só o token pede a lista sem contato pessoal", async () => {
    const consultaDosCandidatos = () => {
      const achada = consultaSql.mock.calls.findLast(([sql]) => String(sql).includes("from prospecting_candidates p"));
      return achada as [string, unknown[]];
    };
    expect((await prospeccao(pedido("prospecting"))).status).toBe(200);
    expect(consultaDosCandidatos()[0]).toContain("not ($2::boolean and coalesce(ct.is_personal, false))");
    expect(consultaDosCandidatos()[1]).toEqual([ORG, true]);

    await prospeccao(pedido("prospecting", "GET", undefined, true));
    expect(consultaDosCandidatos()[1]).toEqual([ORG, false]);
  });
});

describe("teste de uma versão do agente", () => {
  const testar = (contact_id: string, userId: string | null) => {
    semear({ ai_agent_versions: [{ id: id(95), agent_id: id(96), channel_session_id: null }] });
    return testarVersaoDoAgente(falso.cliente as never, {
      orgId: ORG,
      agentId: id(96),
      versionId: id(95),
      pedido: { contact_id, sample_message: "oi" } as PedidoDeTeste,
      ator: { userId, apiTokenId: userId ? null : "tok", requestId: "req" },
    }).catch(() => null);
  };

  it("com contato pessoal, sem pessoa pedindo, responde 404 e o modelo não roda", async () => {
    expect(await testar(PESSOAL, null)).toMatchObject({ ok: false, status: 404, mensagem: "Contato não disponível para este teste." });
    expect(testAgentVersion).not.toHaveBeenCalled();
  });

  it("com contato comum, ou com uma pessoa pedindo, o teste roda", async () => {
    await testar(COMUM, null);
    await testar(PESSOAL, PESSOA);
    expect(testAgentVersion).toHaveBeenCalledTimes(2);
  });
});

describe("marcar de novo um contato que já é pessoal", () => {
  const vazias = { followup_enrollments: [], cron_jobs: [], conversations: [], crm_leads: [], crm_pipelines: [] };
  const marcarFicha = async (contato: string) => {
    const res = await marcarPessoal(pedido(`contacts/${contato}/personal`, "POST"), params({ id: contato }));
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { contact: Linha } }).data.contact;
  };

  it("por token devolve só o id e a marca; a que acabou de marcar segue como sempre", async () => {
    semear(vazias);
    expect(await marcarFicha(PESSOAL)).toEqual({ id: PESSOAL, is_personal: true });
    expect(await marcarFicha(COMUM)).toMatchObject({ id: COMUM, is_personal: true, display_name: "Cliente" });
  });
});

describe("honorários", () => {
  const contrato = (n: number, lead_id: string | null) => ({ id: id(n), lead_id, modelo: "fixo", valor_fixo_cents: 1000 });
  const parcela = (n: number, contrato_id: string) => ({ id: id(n), contrato_id, numero: 1, valor_cents: 500 });
  beforeEach(() =>
    semear({
      honorarios_contratos: [contrato(501, NEGOCIO_PESSOAL), contrato(502, NEGOCIO_COMUM), contrato(503, null)],
      honorarios_parcelas: [parcela(511, id(501)), parcela(512, id(502)), parcela(513, id(503))],
    }),
  );
  const listar = async (busca = "", sessao = false) =>
    (await (await contratos(pedido(`honorarios/contratos${busca}`, "GET", undefined, sessao))).json()) as {
      data: Linha[];
      meta?: Linha;
    };

  it("a lista não traz o contrato de negócio pessoal", async () => {
    expect(idsDe(await listar())).toEqual([id(502), id(503)]);
    expect(idsDe(await listar("?page=1"))).toEqual([id(502), id(503)]);
    expect(idsDe(await listar("", true))).toHaveLength(3);
  });

  it("pedir pelo negócio pessoal responde como negócio que não existe, com o total", async () => {
    for (const pagina of ["", "&page=1", "&page=2"]) {
      const doPessoal = await listar(`?lead_id=${NEGOCIO_PESSOAL}${pagina}`);
      expect(doPessoal).toEqual(await listar(`?lead_id=${id(99)}${pagina}`));
      expect(doPessoal.data).toEqual([]);
    }
    expect((await listar(`?lead_id=${NEGOCIO_COMUM}&page=1`)).meta).toMatchObject({ total: 1 });
    expect((await listar(`?lead_id=${NEGOCIO_PESSOAL}&page=1`, true)).meta).toMatchObject({ total: 1 });
  });

  it("as parcelas do contrato de negócio pessoal respondem 404; as dos outros saem", async () => {
    const ler = (n: number, sessao = false) =>
      parcelas(pedido(`honorarios/contratos/${id(n)}/parcelas`, "GET", undefined, sessao), params({ id: id(n) }));
    const [doPessoal, inexistente] = [await ler(501), await ler(599)];
    expect([doPessoal.status, inexistente.status]).toEqual([404, 404]);
    expect(((await doPessoal.json()) as { error: Linha }).error.message).toBe(
      ((await inexistente.json()) as { error: Linha }).error.message,
    );
    expect(idsDe(await (await ler(502)).json())).toEqual([id(512)]);
    expect(idsDe(await (await ler(503)).json())).toEqual([id(513)]);
    expect(idsDe(await (await ler(501, true)).json())).toEqual([id(511)]);
  });
});

describe("lista de exclusão de campanha", () => {
  const exclusao = (n: number, contact_id: string | null) => ({
    id: id(n),
    contact_id,
    address_tail: "0001",
    reason: `motivo ${n}`,
    source: "manual",
  });
  beforeEach(() =>
    semear({ campaign_suppressions: [exclusao(521, PESSOAL), exclusao(522, COMUM), exclusao(523, null)] }),
  );
  const vivas = () => falso.linhas.campaign_suppressions!.map((l) => l.id);

  it("a lista não traz a de contato pessoal, e a linha sem contato sai sem o motivo", async () => {
    const ler = async (sessao = false) =>
      ((await (await exclusoes(pedido("campaign-suppressions", "GET", undefined, sessao))).json()) as { data: Linha[] })
        .data.map((l) => [l.id, l.reason]);
    expect(await ler()).toEqual([
      [id(522), "motivo 522"],
      [id(523), null],
    ]);
    expect(await ler(true)).toEqual([521, 522, 523].map((n) => [id(n), `motivo ${n}`]));
  });

  it("excluir com contato pessoal responde 404 e não grava; com o comum, grava", async () => {
    const criar = (contact_id: string, sessao = false) =>
      excluirDeCampanha(pedido("campaign-suppressions", "POST", { address: "+5511999990001", contact_id }, sessao));
    const [doPessoal, inexistente] = [await criar(PESSOAL), await criar(id(99))];
    expect([doPessoal.status, inexistente.status]).toEqual([404, 404]);
    expect(((await doPessoal.json()) as { error: Linha }).error.message).toBe(
      ((await inexistente.json()) as { error: Linha }).error.message,
    );
    expect(vivas()).toHaveLength(3);
    expect((await criar(COMUM)).status).toBe(201);
    expect((await criar(PESSOAL, true)).status).toBe(201);
  });

  it("tirar a de contato pessoal responde 404 e ela fica; as outras saem", async () => {
    const tirar = async (n: number, sessao = false) =>
      (
        await tirarExclusao(
          pedido(`campaign-suppressions/${id(n)}`, "DELETE", undefined, sessao),
          params({ id: id(n) }),
        )
      ).status;
    expect(await tirar(521)).toBe(404);
    expect(vivas()).toContain(id(521));
    expect([await tirar(522), await tirar(523)]).toEqual([200, 200]);
    expect(await tirar(521, true)).toBe(200);
    expect(vivas()).toEqual([]);
  });
});

describe("relatórios", () => {
  it("o do faturamento não traz contato pessoal em por_cliente, no topo nem por moeda; os totais ficam", async () => {
    const por_cliente = [PESSOAL, COMUM].map((contact_id) => ({ contact_id, comandas: 1, total_cents: 700 }));
    const relatorio = {
      faturado_cents: 1400,
      por_cliente,
      por_moeda: { BRL: { faturado_cents: 1400, por_cliente }, EUR: { faturado_cents: 0, por_cliente: [] } },
    };
    semear({}, { fn_relatorio_financeiro: relatorio });
    const ler = async (sessao = false) =>
      (
        (await (
          await faturamento(pedido("reports/financeiro?de=2026-12-01&ate=2026-12-02", "GET", undefined, sessao))
        ).json()) as { data: Linha }
      ).data;
    expect(await ler()).toEqual({
      faturado_cents: 1400,
      por_cliente: [por_cliente[1]],
      por_moeda: { BRL: { faturado_cents: 1400, por_cliente: [por_cliente[1]] }, EUR: { faturado_cents: 0, por_cliente: [] } },
    });
    expect(await ler(true)).toEqual(relatorio);
  });

  it("o de perdas conta, por token, só o que o cliente dele traz", async () => {
    const perdido = (n: number, valor: number) => ({
      id: id(n),
      status: "lost",
      closed_at: ONTEM,
      value_cents: valor,
      currency: "BRL",
      lost_reason: "preco",
    });
    semear({ crm_pipelines: [], crm_stages: [], crm_leads: [perdido(532, 200)] });
    const recortado = falso;
    semear({ crm_pipelines: [], crm_stages: [], crm_leads: [perdido(531, 900), perdido(532, 200)] });
    vi.mocked(createAdminClient).mockImplementation(
      (opcoes?: { semPessoal?: boolean }) => (opcoes?.semPessoal ? recortado : falso).cliente as never,
    );
    const ler = async (sessao = false) =>
      ((await (await perdas(pedido("metrics/lost", "GET", undefined, sessao))).json()) as { data: Linha }).data;
    expect(await ler()).toMatchObject({ total: 1, porMoeda: [{ moeda: "BRL", quantidade: 1, valor_cents: 200 }] });
    expect(await ler(true)).toMatchObject({ total: 2, porMoeda: [{ moeda: "BRL", quantidade: 2, valor_cents: 1100 }] });
  });
});

describe("execuções da IA", () => {
  const CONVERSA_PESSOAL = id(541);
  const CONVERSA_COMUM = id(542);
  const conversations = [
    { id: CONVERSA_PESSOAL, contact_id: PESSOAL, contato_pessoal: true },
    { id: CONVERSA_COMUM, contact_id: COMUM, contato_pessoal: false },
  ];

  it("os traços de contato ou conversa pessoal não saem, e o vazio diz o mesmo que o do inexistente", async () => {
    const traco = (n: number, contact_id: string | null, conversation_id: string | null) => ({
      id: id(n),
      contact_id,
      conversation_id,
      abort_reason: null,
      skills: [],
      ferramentas: [],
      kb_sources: [],
    });
    semear({
      conversations,
      agent_turn_traces: [
        traco(543, PESSOAL, null),
        traco(544, null, CONVERSA_PESSOAL),
        traco(545, COMUM, CONVERSA_COMUM),
        traco(546, null, null),
        // Contato e conversa que não existem mais.
        traco(547, id(98), null),
        traco(548, null, id(97)),
      ],
    });
    const ler = async (busca = "", sessao = false) =>
      ((await (await tracos(pedido(`ai/turn-traces${busca}`, "GET", undefined, sessao))).json()) as {
        data: { tracos: Linha[]; total: number; motivo_do_vazio: string | null };
      }).data;
    const todos = await ler();
    expect(todos.tracos.map((l) => l.id)).toEqual([id(545), id(546)]);
    expect(todos.total).toBe(2);
    const semHora = ({ tracos: linhas, total, motivo_do_vazio }: typeof todos) => ({ linhas, total, motivo_do_vazio });
    expect(semHora(await ler(`?contact_id=${PESSOAL}`))).toEqual(semHora(await ler(`?contact_id=${id(99)}`)));
    expect((await ler("", true)).tracos).toHaveLength(6);
  });

  it("as execuções do agente saem sem as de contato pessoal, e o cursor é o da página lida", async () => {
    const AGENTE = id(550);
    const chamada = (n: number, contact_id: string | null) => ({
      id: id(n),
      agent_id: AGENTE,
      contact_id,
      purpose: "agent_turn",
      status: "ok",
      preview_run_id: null,
    });
    semear({ llm_calls: [chamada(551, PESSOAL), chamada(552, COMUM), chamada(553, null)] });
    const ler = async (busca = "", sessao = false) =>
      (await (
        await execucoesDoAgente(pedido(`ai/agents/${AGENTE}/runs${busca}`, "GET", undefined, sessao), params({ id: AGENTE }))
      ).json()) as { data: Linha[]; meta: { cursor: string; has_more: boolean } };
    expect(idsDe(await ler())).toEqual([id(552), id(553)]);
    const pagina = await ler("?limit=1");
    expect(pagina.data).toEqual([]);
    expect(pagina.meta.has_more).toBe(true);
    expect(Buffer.from(pagina.meta.cursor, "base64url").toString()).toContain(id(551));
    expect(idsDe(await ler("", true))).toHaveLength(3);
  });

  describe("decisões do roteador", () => {
    const decisao = (n: number, conversation_id: string | null) => ({
      id: id(n),
      router_id: id(560),
      conversation_id,
      message_id: null,
      job_id: null,
      revisao: null,
      agent_id_esperado: null,
      tempo_total_ms: 10,
    });
    beforeEach(() =>
      semear({
        conversations,
        jev_router_decisions: [decisao(561, CONVERSA_PESSOAL), decisao(562, CONVERSA_COMUM), decisao(563, null), decisao(564, id(97))],
      }),
    );

    it("as de conversa pessoal não saem nem entram no resumo", async () => {
      const ler = async (sessao = false) =>
        ((await (await roteamentos(pedido("ai/routing-results", "GET", undefined, sessao))).json()) as {
          data: { casos: Linha[]; resumo: { total: number } };
        }).data;
      const porToken = await ler();
      expect(porToken.casos.map((c) => c.id)).toEqual([id(562), id(563)]);
      expect(porToken.resumo.total).toBe(2);
      expect((await ler(true)).resumo.total).toBe(4);
    });

    it("revisar a de conversa pessoal responde 404 e não grava; a comum é revisada", async () => {
      const revisar = async (n: number, sessao = false) =>
        (
          await revisarRoteamento(
            pedido(`ai/routing-results/${id(n)}`, "PATCH", { revisao: "correto" }, sessao),
            params({ id: id(n) }),
          )
        ).status;
      expect(await revisar(561)).toBe(404);
      expect(await revisar(564)).toBe(404);
      expect(falso.linhas.jev_router_decisions!.map((l) => l.revisao)).toEqual([null, null, null, null]);
      expect(await revisar(562)).toBe(200);
      expect(await revisar(561, true)).toBe(200);
    });
  });
});

describe("retomadas pendentes", () => {
  it("a de negócio pessoal não sai para o token", async () => {
    const retomada = (n: number, lead_id: string) => ({ id: id(n), lead_id, status: "pending", expires_at: "2099-01-01T00:00:00.000Z" });
    semear({ crm_lead_reactivations: [retomada(571, NEGOCIO_PESSOAL), retomada(572, NEGOCIO_COMUM)] });
    const ler = async (sessao = false) =>
      ((await (await retomadas(pedido("leads/reactivations", "GET", undefined, sessao))).json()) as {
        data: { items: Linha[] };
      }).data.items.map((l) => l.lead_id);
    expect(await ler()).toEqual([NEGOCIO_COMUM]);
    expect(await ler(true)).toEqual([NEGOCIO_PESSOAL, NEGOCIO_COMUM]);
  });
});

describe("destinatários de campanha", () => {
  it("a linha de contato pessoal não sai, e o cursor é o da página lida", async () => {
    const CAMPANHA = id(580);
    const destinatario = (n: number, contact_id: string) => ({
      id: id(n),
      campaign_id: CAMPANHA,
      contact_id,
      status: "sent",
      exclusion_reason: null,
    });
    semear({ campaign_recipients: [destinatario(581, PESSOAL), destinatario(582, COMUM), destinatario(583, OUTRO_COMUM)] });
    const ler = async (busca = "", sessao = false) =>
      (await (
        await destinatarios(
          pedido(`campaigns/${CAMPANHA}/recipients${busca}`, "GET", undefined, sessao),
          params({ id: CAMPANHA }),
        )
      ).json()) as { data: Linha[]; meta: { cursor: string | null; has_more: boolean } };
    const todos = await ler();
    expect(idsDe(todos)).toEqual([id(582), id(583)]);
    expect(todos.data[0]!.contacts).toMatchObject({ display_name: "Cliente" });
    const pagina = await ler("?limit=1");
    expect(pagina.data).toEqual([]);
    expect(pagina.meta).toMatchObject({ has_more: true, cursor: expect.any(String) });
    expect(idsDe(await ler("", true))).toHaveLength(3);
  });
});

describe("importação do histórico do número", () => {
  it("as leituras não pedem o cursor, e o token recebe só o código do erro", async () => {
    const CANAL = id(590);
    const erro = "waha_timeout: sem resposta (http://canal/chats/5511999990001@c.us/messages)";
    const semCodigo = "sem resposta de 5511999990001@c.us";
    const importacao = (n: number, origem: string, status: string, erro: string) => ({
      id: id(n),
      channel_session_id: CANAL,
      origem,
      status,
      erro,
    });
    semear({
      channel_sessions: [{ id: CANAL, metadata: {} }],
      importacoes_de_historico: [importacao(591, "manual", "erro", erro), importacao(592, "queda", "rodando", semCodigo)],
    });
    const colunas: string[] = [];
    type Leitor = { select: (c: string) => unknown };
    const real = falso.cliente as { from: (tabela: string) => Leitor };
    const from = (tabela: string) => {
      const cadeia = real.from(tabela);
      if (tabela !== "importacoes_de_historico") return cadeia;
      return { select: (c: string) => (colunas.push(c), cadeia.select(c)) };
    };
    vi.mocked(createAdminClient).mockImplementation(() => ({ from }) as never);
    const ler = async (sessao = false) => {
      const res = await andamentoDoHistorico(
        pedido(`channel-sessions/${CANAL}/historico`, "GET", undefined, sessao),
        params({ id: CANAL }),
      );
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as { data: Record<"importacao" | "recuperacao_da_queda", Linha> };
      return [data.importacao.erro, data.recuperacao_da_queda.erro];
    };
    expect(await ler()).toEqual(["waha_timeout", "erro"]);
    expect(await ler(true)).toEqual([erro, semCodigo]);
    expect(colunas).toHaveLength(4);
    for (const lidas of colunas) {
      const lista = lidas.split(",").map((c) => c.trim());
      expect(lista).toEqual(expect.arrayContaining(["id", "status", "dias", "previa", "erro", "conversas_feitas"]));
      expect(lista).not.toContain("cursor");
      expect(lista).not.toContain("*");
    }
  });
});

describe("dispensar duplicata", () => {
  it("com contato pessoal responde como o inexistente e não grava; com dois comuns, dispensa", async () => {
    vi.mocked(dispensarParDeContatos).mockResolvedValue({ ok: true, criada: true, candidatos: [COMUM, OUTRO_COMUM] });
    const dispensar = (a: string, b: string, sessao = false) =>
      dispensarDuplicata(pedido("contacts/duplicates/dismiss", "POST", { contact_ids: [a, b] }, sessao));
    const doPessoal = await dispensar(COMUM, PESSOAL);
    expect(doPessoal.status).toBe(404);
    expect(dispensarParDeContatos).not.toHaveBeenCalled();
    expect((await dispensar(COMUM, OUTRO_COMUM)).status).toBe(201);
    expect((await dispensar(COMUM, PESSOAL, true)).status).toBe(201);
    vi.mocked(dispensarParDeContatos).mockResolvedValue({ ok: false, motivo: "nao_encontrado" });
    const inexistente = await dispensar(COMUM, id(99));
    expect(inexistente.status).toBe(404);
    expect(((await doPessoal.json()) as { error: Linha }).error.message).toBe(
      ((await inexistente.json()) as { error: Linha }).error.message,
    );
  });
});

describe("pessoa do cadastro ligada a contato pessoal", () => {
  const EMPRESA = id(700);
  const OUTRA_EMPRESA = id(701);
  const RESERVADA = id(702);
  const VISIVEL = id(703);
  const SEM_CONTATO = id(704);
  const VINCULO_RESERVADO = id(705);
  const VINCULO_VISIVEL = id(706);
  const FUNIL = id(707);
  const ETAPA = id(708);

  // A pessoa reservada tem um contato pessoal e um comum: basta um pessoal. O recorte da leitura é medido em
  // `cliente-sem-pessoal.test.ts`; aqui o cliente recortado é o mesmo banco sem o que é pessoal.
  let completo: typeof falso;
  let recortado: typeof falso;
  beforeEach(() => {
    const contatos = [
      { id: PESSOAL, person_id: RESERVADA, is_personal: true, is_anonymized: false, email: "reservado@exemplo.com" },
      { id: COMUM, person_id: RESERVADA, is_personal: false, is_anonymized: false, phone_number: null, custom_fields: {}, tags: [] },
      { id: OUTRO_COMUM, person_id: VISIVEL, is_personal: false, is_anonymized: false, phone_number: null, custom_fields: {}, tags: [] },
    ];
    const gente = [
      { id: RESERVADA, full_name: "Pessoa Reservada", email: null, contato_pessoal: true },
      { id: VISIVEL, full_name: "Pessoa Visível", email: null, contato_pessoal: false },
      { id: SEM_CONTATO, full_name: "Pessoa sem contato", email: null, contato_pessoal: false },
    ];
    const vinculo = (vinculoId: string, person_id: string, company_id: string) => ({
      id: vinculoId, person_id, company_id, job_title: "Cargo", is_primary: true,
    });
    const negocio = (n: number, contact_id: string) => ({
      id: id(n), pipeline_id: FUNIL, stage_id: ETAPA, contact_id, status: "open", title: "Negócio", position_in_stage: n,
      owner_user_id: null, owner_agent_id: null, owner_kind: null, tags: [], custom_fields: {}, stage_changed_at: ONTEM,
      contato_pessoal: false,
    });
    const banco = (soComuns: boolean) => {
      semear({
        contacts: contatos.filter((c) => !soComuns || !c.is_personal),
        people: gente.filter((p) => !soComuns || !p.contato_pessoal),
        companies: [{ id: EMPRESA, trade_name: "Empresa" }, { id: OUTRA_EMPRESA, trade_name: "Outra empresa" }],
        company_people: [vinculo(VINCULO_RESERVADO, RESERVADA, EMPRESA), vinculo(VINCULO_VISIVEL, VISIVEL, EMPRESA)],
        crm_pipelines: [{ id: FUNIL, name: "Funil", settings: {}, vocabulary: null, is_archived: false }],
        crm_stages: [{ id: ETAPA, pipeline_id: FUNIL, name: "Novo", slug: "novo", position: 1, is_archived: false }],
        crm_leads: [negocio(710, COMUM), negocio(711, OUTRO_COMUM)],
      });
      return falso;
    };
    recortado = banco(true);
    completo = banco(false);
    vi.mocked(createAdminClient).mockImplementation(
      (opcoes?: { semPessoal?: boolean }) => (opcoes?.semPessoal ? recortado : completo).cliente as never,
    );
  });
  /** Status e erro, sem o que muda a cada pedido. */
  const recusa = async (res: Response) => {
    const { error } = (await res.json()) as { error: Linha };
    return [res.status, error.code, error.message];
  };
  const dados = async (res: Response) => ((await res.json()) as { data: Linha }).data;

  it("a lista não a traz, nem no total; a sem contato continua, e a sessão recebe todas", async () => {
    const doToken = (await (await pessoas(pedido("people?page=1&limit=10"))).json()) as { data: Linha[]; meta: Linha };
    expect(idsDe(doToken)).toEqual([VISIVEL, SEM_CONTATO]);
    expect(doToken.meta.total).toBe(2);
    expect(idsDe(await (await pessoas(pedido("people", "GET", undefined, true))).json())).toEqual([
      RESERVADA, VISIVEL, SEM_CONTATO,
    ]);
  });

  it("pelo endereço, ler e alterar respondem como a inexistente, e nada é gravado", async () => {
    const ler = (p: string, sessao = false) => pessoa(pedido(`people/${p}`, "GET", undefined, sessao), params({ id: p }));
    const alterarNota = (p: string, sessao = false) =>
      mudarPessoa(pedido(`people/${p}`, "PATCH", { notes: "Nova" }, sessao), params({ id: p }));
    for (const pedir of [ler, alterarNota]) {
      const daReservada = await recusa(await pedir(RESERVADA));
      expect(daReservada).toEqual([404, "not_found", "Pessoa não encontrada."]);
      expect(await recusa(await pedir(id(799)))).toEqual(daReservada);
      expect((await pedir(VISIVEL)).status).toBe(200);
      expect((await pedir(SEM_CONTATO)).status).toBe(200);
    }
    expect(completo.linhas.people!.map((p) => p.notes)).toEqual([undefined, "Nova", "Nova"]);
    expect((await ler(RESERVADA, true)).status).toBe(200);
    expect((await alterarNota(RESERVADA, true)).status).toBe(200);
  });

  it("a ficha da empresa não traz o vínculo dela; a sessão recebe os dois", async () => {
    const vinculos = async (sessao = false) => {
      const res = await empresa(pedido(`companies/${EMPRESA}`, "GET", undefined, sessao), params({ id: EMPRESA }));
      expect(res.status).toBe(200);
      return ((await dados(res)).people as Linha[]).map((v) => v.person_id);
    };
    expect(await vinculos()).toEqual([VISIVEL]);
    expect(await vinculos(true)).toEqual([RESERVADA, VISIVEL]);
  });

  it("vincular a uma empresa responde como a pessoa inexistente e não grava; a comum é vinculada", async () => {
    const pedir = (person_id: string, sessao = false) =>
      vincular(pedido("company-people", "POST", { company_id: OUTRA_EMPRESA, person_id }, sessao));
    const daReservada = await recusa(await pedir(RESERVADA));
    expect(daReservada).toEqual([404, "not_found", "Pessoa não encontrada."]);
    expect(await recusa(await pedir(id(799)))).toEqual(daReservada);
    expect(recortado.linhas.company_people).toHaveLength(2);
    expect((await pedir(VISIVEL)).status).toBe(201);
    expect((await pedir(RESERVADA, true)).status).toBe(201);
  });

  it("alterar o vínculo dela responde como o vínculo inexistente e não grava; o comum muda", async () => {
    const pedir = (vinculo: string, sessao = false) =>
      mudarVinculo(pedido(`company-people/${vinculo}`, "PATCH", { job_title: "Novo" }, sessao), params({ id: vinculo }));
    const daReservada = await recusa(await pedir(VINCULO_RESERVADO));
    expect(daReservada).toEqual([404, "not_found", "Vínculo não encontrado."]);
    expect(await recusa(await pedir(id(799)))).toEqual(daReservada);
    expect((await pedir(VINCULO_VISIVEL)).status).toBe(200);
    expect(recortado.linhas.company_people!.map((v) => v.job_title)).toEqual(["Cargo", "Novo"]);
    expect((await pedir(VINCULO_RESERVADO, true)).status).toBe(200);
  });

  it("ligar um contato a ela responde como a pessoa inexistente e não grava; à comum, liga", async () => {
    const pedir = (person_id: string, sessao = false) =>
      ligarPessoa(pedido(`contacts/${OUTRO_COMUM}/person`, "PATCH", { person_id }, sessao), params({ id: OUTRO_COMUM }));
    const daReservada = await recusa(await pedir(RESERVADA));
    expect(daReservada).toEqual([404, "not_found", "Pessoa não encontrada."]);
    expect(await recusa(await pedir(id(799)))).toEqual(daReservada);
    expect(recortado.linhas.contacts!.find((c) => c.id === OUTRO_COMUM)!.person_id).toBe(VISIVEL);
    expect((await pedir(SEM_CONTATO)).status).toBe(200);
    expect((await pedir(RESERVADA, true)).status).toBe(200);
  });

  // A sessão, no quadro: `app/api/v1/pipelines/[id]/board/route-empresa-no-card.test.ts`.
  it("no quadro, a empresa não chega pelo vínculo dela; pelo da comum, chega", async () => {
    const res = await quadro(pedido(`pipelines/${FUNIL}/board`), params({ id: FUNIL }));
    expect(res.status).toBe(200);
    const leads = (await dados(res)).leads as Linha[];
    expect(leads.map((l) => [l.id, l.contact_company_name])).toEqual([
      [id(710), undefined],
      [id(711), "Empresa"],
    ]);
  });
});
