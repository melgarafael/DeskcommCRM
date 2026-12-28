// @vitest-environment node
import { integrarRevisao, dadosDoCatalogo } from "./integrar";
import { planoAssinado } from "../plano";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { it, expect, beforeEach, vi } from "vitest";
import { buscarConhecimento } from "@/lib/ai/knowledge/busca";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { responderComIaDaEmpresa } from "../modelo";
import { fontesInbox } from "./leitura-do-apoio";
import { consultarRegistro } from "./leitura-do-registro";
import { consultarOperacao, fontesOperacao } from "./leitura-da-operacao";
import { proporOperacao } from "./revisao-da-operacao";
import {
  consultaOperacao,
  pedidoOperacao,
  type ConsultaOperacao,
  type PedidoOperacao,
} from "./operacao-ia-schema";
import {
  consultarConfiguracao,
  prepararConfiguracao,
  salvarConfiguracao,
  conferirConfiguracao,
} from "./configuracao-de-ia";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { enrollFollowupFlow } from "@/lib/followup/enroll";
import { avancar, revisarPendentes } from "./executar-plano";
import { planoValido } from "../assinatura-do-plano";
import type * as Busca from "@/lib/ai/knowledge/busca";
import type * as Retomada from "@/lib/escalacao/retomada";
import type { Plano } from "./plano";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    via: "session",
    organizationId: org,
    actor: { type: "user", id: usuario },
  }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async () => ({ conversation_id: conversa }),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/leads/activity-write-failure", () => ({ registraFalhaDeAtividade: vi.fn() }));
vi.mock("@/lib/ai/knowledge/busca", async (original) => ({
  ...(await original<typeof Busca>()),
  buscarConhecimento: vi.fn(
    async (_db: unknown, q: { organizationId: string; knowledgeSourceIds: string[] }) => {
      expect(q.organizationId).toBe(org);
      expect(q.knowledgeSourceIds).toEqual([material]);
      return {
        trechos: [
          { knowledge_source_id: material, content: "Dois dias", similarity: 0.9 },
          { knowledge_source_id: randomUUID(), content: "privado" },
        ],
      };
    },
  ),
}));
vi.mock("@/lib/leads/reactivation", () => ({
  propoeReativacao: async (_db: unknown, q: { organizationId: string; leadId: string }) => {
    expect(q).toMatchObject({ organizationId: org, leadId: negocio });
    const id = randomUUID();
    banco.crm_lead_reactivations!.push(linha({ id, lead_id: negocio, status: "pending" }));
    return { id };
  },
}));
vi.mock("@/lib/escalacao/retomada", async (original) => ({
  ...(await original<typeof Retomada>()),
  devolverAtendimentoAoAgente: async (
    ctx: { requestId: string; actor: { id: string } },
    q: { conversationId: string; expectedAssignee: string | null },
  ) => {
    expect(ctx.actor.id).toBe(usuario);
    expect(q.conversationId).toBe(conversa);
    expect(q.expectedAssignee).toBe(banco.conversations![0]!.assigned_to_user_id);
    Object.assign(banco.conversations![0]!, {
      bot_silenced_until: null,
      assigned_to_user_id: null,
      assignee_kind: "ai",
    });
    banco.contacts![0]!.force_human = false;
    await audit({
      action: "ai.reactivated_by_agent",
      organizationId: org,
      actorUserId: usuario,
      requestId: ctx.requestId,
      resourceType: "conversation",
      resourceId: conversa,
    });
    return { ok: true };
  },
}));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn() }));
vi.mock("@/lib/followup/agent-followup-gate", () => ({
  resolveAgentForAutomaticTrigger: async () => null,
  createSupabaseFollowupGateDb: vi.fn(),
}));
vi.mock("@/lib/followup/elegibilidade-do-negocio", () => ({
  resolverNegocioDaFronteira: async () => negocio,
}));
vi.mock("@/lib/cron/piso-ocioso", () => ({ invalidarRetrato: vi.fn() }));
vi.mock("../modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("../limite", () => ({ limiteDeMensagens: async () => ({ allowed: true }) }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  modulosLigados: async () => [],
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  capacidadesDaOrganizacao: async () => [],
}));
vi.mock("@/lib/navigation/interface", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  destinosDaInterface: () => telas.map((href) => ({ href })),
}));
const telas = [
  "/app/ai/memory",
  "/app/ai/followups",
  "/app/inbox",
  "/app/contacts",
  "/app/kanban",
  "/app/ai/agents",
  "/app/ai/evolution",
  "/app/connections",
  "/app/webhooks",
  "/app/ai/knowledge/sources",
];
const org = randomUUID(),
  usuario = randomUUID(),
  ana = randomUUID(),
  negocio = randomUUID(),
  conversa = randomUUID(),
  etapa = randomUUID(),
  funil = randomUUID(),
  fluxo = randomUUID(),
  versao = randomUUID(),
  material = randomUUID(),
  regra = randomUUID(),
  entrada = randomUUID();
const url = "http://localhost/api/v1/assistente-gerencial/plano";
type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>;
const linha = (v: Linha) => ({
  organization_id: org,
  updated_at: "2026-01-01T00:00:00.000Z",
  ...v,
});
const filtros = {
  "contacts.is_personal": false,
  "contacts.is_anonymized": false,
  "contacts.is_merged_into": null,
  "contacts.organization_id": org,
  "contacts.name": "Ana",
};
function from(nome: string) {
  const linhas = banco[nome];
  if (!linhas) throw Error("Tabela inesperada " + nome);
  let rows = linhas.slice(),
    uma = false,
    patch: Linha | undefined;
  function executar() {
    if (patch) for (const x of rows) Object.assign(x, patch);
    if (uma && rows.length > 1) throw Error("Mais de uma linha");
    return {
      data: structuredClone(uma ? (rows[0] ?? null) : rows),
      count: rows.length,
      error: null,
    };
  }
  const q = {
    eq: (k: string, v: unknown) => {
      rows = rows.filter((x) => x[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    ilike: (k: string, v: string) => q.eq(k, v),
    in: (k: string, vs: unknown[]) => {
      rows = rows.filter((x) => vs.includes(x[k]));
      return q;
    },
    order: () => q,
    limit: (n: number) => {
      rows = rows.slice(0, n);
      return q;
    },
    maybeSingle: () => {
      uma = true;
      return q;
    },
    single: () => {
      uma = true;
      return executar();
    },
    select: (campos: string) => {
      if (nome === "webhook_sources") {
        // A sessão não tem acesso aos segredos da fonte na migração 9794.
        expect(campos).not.toMatch(/\*|_encrypted|_iv\b|_hash\b/);
      }
      return q;
    },
    or: (v: string) => {
      if (v.startsWith("valid_until"))
        rows = rows.filter((x) => !x.valid_until || String(x.valid_until) >= v.slice(-10));
      return q;
    },
    then: (ok: (r: ReturnType<typeof executar>) => void) => ok(executar()),
    throwOnError: executar,
    update: (v: Linha) => {
      patch = v;
      return q;
    },
    insert: (v: Linha) => {
      rows = [
        linha({
          id: randomUUID(),
          enabled: true,
          cancelled_at: null,
          created_at: new Date().toISOString(),
          ...v,
        }),
      ];
      linhas.push(...rows);
      return q;
    },
  };
  return q;
}
const db = { from } as unknown as ContextoPlano["db"];
const c = { org, usuario, db, requestId: randomUUID() };
beforeEach(() => {
  vi.clearAllMocks();

  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "manager" },
    user: { id: usuario, idioma: "pt-BR" },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(audit).mockImplementation(async (e) => {
    banco.api_audit_log!.push(
      linha({
        organization_id: e.organizationId,
        actor_user_id: e.actorUserId,
        action: e.action,
        resource_id: e.resourceId,
        resource_type: e.resourceType,
        request_id: e.requestId,
        metadata: e.metadata,
        created_at: new Date().toISOString(),
      }),
    );
  });
  banco = {
    organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
    contacts: [
      linha({
        name: "Ana",
        id: ana,
        tags: [],
        is_personal: false,
        is_anonymized: false,
        is_merged_into: null,
        is_blocked: false,
        ai_opt_out: false,
        force_human: false,
        consent: {},
      }),
    ],
    conversations: [
      linha({
        ...filtros,
        id: conversa,
        contact_id: ana,
        contacts: { name: "Ana", is_personal: false },
        is_group: false,
        service_revision: 1,
        last_inbound_at: null,
        channel: "web",
        status: "open",
        assigned_to_user_id: usuario,
        assigned_to_user_name: "Ana Maria",
        assignee_kind: "user",
        bot_silenced_until: null,
      }),
    ],
    crm_leads: [
      linha({
        ...filtros,
        id: negocio,
        contact_id: ana,
        title: "Casa",
        stage_id: etapa,
        pipeline_id: funil,
        status: "open",
        tags: [],
      }),
    ],
    crm_stages: [
      linha({ id: etapa, name: "Visita", pipeline_id: funil, expected_duration_hours: 12 }),
    ],
    crm_pipelines: [linha({ id: funil, name: "Imóveis", is_default: true, is_archived: false })],
    channel_sessions: [
      linha({
        display_name: "Comercial",
        status: "connected",
        archived_at: null,
        provider: PROVIDERS_DE_MENSAGEM[0],
      }),
    ],
    webhook_sources: [
      linha({ id: entrada, name: "Site", path_token: "privado", secret_encrypted: "privado" }),
    ],
    webhook_events_log: [
      linha({
        webhook_path_token: "privado",
        valid_signature: false,
        payload_parsed: { cidade: "privado" },
      }),
    ],
    automation_rules: [
      linha({
        id: regra,
        name: "Distribuir",
        actions: [{ type: "etiqueta", config: "privado" }],
        conditions: [],
      }),
    ],
    automation_rule_runs: [
      linha({
        rule_id: regra,
        status: "failed",
        automation_rules: { name: "Distribuir" },
        actions_result: [{ type: "etiqueta", status: "failed", error: "privado" }],
      }),
    ],
    flywheel_distiller_proposals: [linha({ content: "Rever prazo", evidence: "privado" })],
    ai_agents: [linha({ name: "Vendas", id: randomUUID(), published_version_id: versao })],
    ai_agent_versions: [linha({ id: versao, knowledge_source_ids: [material] })],
    ai_knowledge_sources: [
      linha({ id: material, name: "Manual", is_active: true, last_index_status: "ok" }),
    ],
    org_memory_entries: [linha({ title: "Antiga", status: "active", valid_until: "2000-01-01" })],
    followup_flow_pointers: [
      linha({
        id: fluxo,
        name: "Pós-venda",
        surface: "followup",
        status: "active",
        active_version_id: versao,
      }),
    ],
    followup_flow_versions: [
      linha({
        id: versao,
        graph: {
          nodes: [
            { type: "trigger", id: "a", label: "Iniciar", position: { x: 0, y: 0 }, config: {} },
            {
              type: "end",
              id: "b",
              label: "Fim",
              position: { x: 200, y: 0 },
              config: { outcome: "exhausted" },
            },
          ],
          edges: [{ id: "e", source: "a", target: "b", condition: { type: "always" } }],
        },
      }),
    ],
    followup_enrollments: [],
    cron_jobs: [],
    crm_lead_reactivations: [],
    api_audit_log: [],
  };
});
const inbox = () => fontesInbox(new Set([conversa]), new Map(), conversa);
const fontes = () => fontesOperacao(new Map());
const ler = (q: ConsultaOperacao, f = fontes()) =>
  consultarOperacao(c, consultaOperacao.parse(q), telas, f);
const preparar = (q: PedidoOperacao, f = fontes()) =>
  proporOperacao(c, pedidoOperacao.parse(q), f, inbox());
const ficha = async (f: ReturnType<typeof fontes>, lead = false) => {
  const r = await consultarRegistro(
    c,
    lead
      ? { fonte: "negocio", negocio: "Casa", pessoa: "Ana", situacao: "open" }
      : { fonte: "contato", pessoa: "Ana", negocio: null },
    telas,
    f.registros,
    null,
  );
  if (!("referencia" in r) || !r.referencia) throw Error("Sem referência.");
  return r.referencia;
};
const texto =
  "A Ana pediu para eu voltar a falar sobre o orçamento daqui a dois dias. Deixe o retorno marcado.";
const agendar = (contato: string) =>
  ({
    acao: "agendar_retorno",
    contato,
    quando: null,
    em_horas: 48,
    motivo: "Orçamento",
    promessa: "Retomar a conversa sobre o orçamento.",
  }) as const;
async function confirmar(p: Plano) {
  expect(planoValido(integrarRevisao(p), org, usuario)).toBe(true);
  await revisarPendentes(c, p.dados, false);
  return avancar(c, p.dados, true, url);
}
async function janela(modo: string, msg: string, body?: unknown) {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools, messages }) => {
    expect(messages.at(-1)?.content).toEqual(msg);
    const op = { toolCallId: randomUUID(), messages: [], context: {} };
    const chamar = async (nome: string, valor: unknown) => {
      const t = tools![nome]!;
      if (!(t.inputSchema instanceof z.ZodType)) throw Error("Falta esquema");
      return t.execute!(t.inputSchema.parse(valor) as never, op);
    };
    const r = (await chamar("consultar_registro_comercial", {
      consulta: { fonte: "contato", pessoa: "Ana", negocio: null },
    })) as { referencia: string };
    const contato = r.referencia;
    expect(
      await chamar("consultar_operacao_ia", { consulta: { fonte: "retornos", contato } }),
    ).toMatchObject({ retornos: [] });
    if (modo === "orientar") expect(tools!.revisar_operacao_ia).toBeUndefined();
    else
      expect(await chamar("revisar_operacao_ia", { pedido: agendar(contato) })).toEqual({
        estado: "aguardando_confirmacao",
      });
    return {
      result: {
        text:
          modo === "orientar"
            ? "Confira o prazo antes de agendar."
            : "Confira os dados antes de confirmar.",
      },
    } as never;
  });
  const r = await conversar(
    new Request(url.replace("/plano", "/conversa"), {
      method: "POST",
      body: JSON.stringify(
        body ?? {
          modo,
          organizacao_da_aba: org,
          usuario_da_aba: usuario,
          caminho: "/app/inbox",
          fuso_local: "America/Sao_Paulo",
          conversa_id: null,
          mensagens: [{ role: "user", content: msg }],
        },
      ),
    }),
  );
  expect(r.status).toBe(200);
  return (await r.json()).data;
}

it("diagnostica canal, entrada e falha sem revelar credenciais, valores ou erros brutos", async () => {
  const f = fontes();
  expect(await ler({ fonte: "canais" })).toMatchObject({ canais: [{ status: "connected" }] });
  const fontesDoSite = await ler({ fonte: "entradas" }, f),
    regras = await ler({ fonte: "regras" }, f);
  if (!("entradas" in fontesDoSite) || !fontesDoSite.entradas?.[0]?.entrada)
    throw new Error("A consulta não retornou uma entrada identificada");
  if (!("regras" in regras) || !regras.regras?.[0]?.regra)
    throw new Error("A consulta não retornou uma regra identificada");
  expect(JSON.stringify(fontesDoSite)).not.toContain("privado");
  const eventos = await ler(
    { fonte: "recebimentos", entrada: fontesDoSite.entradas[0].entrada },
    f,
  );
  const execucoes = await ler(
    { fonte: "execucoes", regra: regras.regras[0].regra, so_falhas: true },
    f,
  );
  expect(eventos).toMatchObject({
    recebimentos: [{ assinatura_valida: false, campos: ["cidade"] }],
  });
  expect(execucoes).toMatchObject({
    execucoes: [{ situacao: "failed", acoes_com_falha: ["etiqueta"] }],
  });
  expect(JSON.stringify([fontesDoSite, regras, eventos, execucoes])).not.toContain("privado");
  await expect(ler({ fonte: "recebimentos", entrada })).rejects.toThrow();
  await expect(ler({ fonte: "execucoes", regra, so_falhas: true })).rejects.toThrow();
});
it("busca no acervo do agente e mantém evidências privadas das sugestões fora da conversa", async () => {
  const q = { fonte: "conhecimento", agente: "Vendas", pergunta: "Quanto demora?" } as const;
  expect(await ler({ fonte: "materiais" })).toMatchObject({ materiais: [{ name: "Manual" }] });
  expect(await ler(q)).toMatchObject({ trechos: [{ fonte: "Manual", texto: "Dois dias" }] });
  await expect(consultarOperacao(c, q, ["/app/ai/knowledge/sources"], fontes())).rejects.toThrow(
    "permissão",
  );
  banco.ai_agent_versions![0]!.knowledge_source_ids = [];
  expect(await ler(q)).toMatchObject({ trechos: [] });
  const r = await ler({ fonte: "melhorias" });
  expect(r).toMatchObject({ sugestoes: [{ sugestao: "Rever prazo" }] });
  expect(JSON.stringify(r)).not.toContain("privado");
});
it("respeita o limite de similaridade do agente e ignora fontes desativadas", async () => {
  banco.ai_agents![0]!.config = { rag_similarity_threshold: 0.78 };
  const q = { fonte: "conhecimento", agente: "Vendas", pergunta: "Qual o prazo?" } as const;
  await ler(q);
  expect(buscarConhecimento).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ limiar: 0.78 }),
  );
  banco.ai_knowledge_sources![0]!.is_active = false;
  expect(await ler(q)).toMatchObject({ trechos: [], aviso: expect.stringContaining("ativo") });
  expect(buscarConhecimento).toHaveBeenCalledTimes(1);
});
it.each([401, 403])("distingue recusa %i do provedor de acervo vazio", async (statusCode) => {
  vi.mocked(buscarConhecimento).mockRejectedValueOnce(
    Object.assign(new Error("credencial privada"), { name: "AI_APICallError", statusCode }),
  );
  await expect(
    ler({ fonte: "conhecimento", agente: "Vendas", pergunta: "Qual o prazo?" }),
  ).rejects.toThrow(
    /^O provedor recusou a autorização .*IA › Credenciais.*configuração separada\.$/,
  );
});
it("grava pela rota humana de memória, confirma a autoria e ignora entradas vencidas", async () => {
  const p = await prepararConfiguracao(
    c,
    { tipo: "memoria", nome: "Entrega", texto: "Dois dias úteis", validade: null },
    [],
  );
  const antes = vi.fn();
  await salvarConfiguracao(c, p, antes);
  expect(antes).toHaveBeenCalledOnce();
  expect(await conferirConfiguracao(c, p)).toMatchObject({ id: p.id });
  expect(await consultarConfiguracao(c, "memoria", null, telas)).toMatchObject([
    { title: "Entrega" },
  ]);
  expect(await consultarConfiguracao(c, "memoria", "Entrega", telas)).toMatchObject([
    { body: "Dois dias úteis" },
  ]);
  const antiga = await prepararConfiguracao(
    c,
    { tipo: "memoria", nome: "Férias", texto: "Empresa fechada", validade: "2001-01-01" },
    [],
  );
  await expect(salvarConfiguracao(c, antiga, antes)).rejects.toThrow("validade");
});
it("na janela orienta, prepara, grava e recupera sem repetir, depois cancela o retorno correto", async () => {
  expect((await janela("orientar", texto)).plano).toBeUndefined();
  const recebido = planoAssinado.parse((await janela("preparar", texto)).plano);
  expect(planoValido(recebido, org, usuario)).toBe(true);
  const plano = { dados: dadosDoCatalogo(recebido.dados) };
  const f = fontes(),
    contato = await ficha(f);
  const direto = await preparar(agendar(contato), f);
  const primeiro = plano.dados.passos[0];
  if (!primeiro || !("efeito" in primeiro)) throw new Error("Faltou o efeito para revisão");
  expect(primeiro.efeito).toMatchObject({
    acao: "agendar_retorno",
    motivo: "Orçamento",
  });
  expect(direto.dados.passos[0]).toMatchObject({
    fichaId: ana,
    efeito: { acao: "agendar_retorno", motivo: "Orçamento" },
  });
  expect(banco.cron_jobs).toHaveLength(0);
  const salvo = await confirmar(plano);
  expect(await avancar(c, plano.dados, false, url)).toEqual(salvo);
  expect(banco.cron_jobs).toHaveLength(1);
  await expect(confirmar(direto)).rejects.toThrow();
  const r = await ler({ fonte: "retornos", contato }, f);
  if (!("retornos" in r) || !r.retornos?.[0]?.retorno)
    throw new Error("A consulta não retornou o agendamento");
  const cancelamento = await preparar(
    {
      acao: "cancelar_retorno",
      contato,
      retorno: r.retornos[0].retorno,
      motivo: "Pedido da cliente",
    },
    f,
  );
  const cancelado = await confirmar(cancelamento);
  expect(await avancar(c, cancelamento.dados, false, url)).toEqual(cancelado);
  expect(banco.cron_jobs![0]!.enabled).toBe(false);
  expect(banco.api_audit_log).toHaveLength(2);
});
it("recusa prazo inválido, alvo pessoal, suporte somente leitura e empresa alterada", async () => {
  const f = fontes(),
    contato = await ficha(f);
  await expect(
    preparar({ ...agendar(contato), em_horas: null, quando: "2020-01-01T00:00:00Z" }, f),
  ).rejects.toThrow();
  const p = await preparar(agendar(contato), f);
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(new Response() as never);
  await expect(confirmar(p)).rejects.toThrow();
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: randomUUID() },
    user: { id: usuario },
  } as never);
  await expect(confirmar(p)).rejects.toThrow();
  banco.contacts![0]!.is_personal = true;
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.cron_jobs).toHaveLength(0);
});
it("vincula publicação revisada à inscrição e não cria outra se perder a resposta", async () => {
  const f = fontes(),
    contato = await ficha(f);
  const lista = await ler({ fonte: "fluxos" }, f);
  if (!("fluxos" in lista) || !lista.fluxos?.[0]?.fluxo)
    throw new Error("A consulta não retornou o fluxo");
  const p = await preparar({ acao: "iniciar_fluxo", contato, fluxo: lista.fluxos[0].fluxo }, f);
  banco.followup_flow_pointers![0]!.active_version_id = randomUUID();
  await expect(confirmar(p)).rejects.toThrow();
  expect(
    await enrollFollowupFlow(db, {
      organizationId: org,
      contactId: ana,
      actorUserId: usuario,
      pointerId: fluxo,
      expectedVersionId: versao,
      requestId: randomUUID(),
    }),
  ).toMatchObject({ ok: false, code: "conflict" });
  banco.followup_flow_pointers![0]!.active_version_id = versao;
  const salvo = await confirmar(p);
  expect(await avancar(c, p.dados, false, url)).toEqual(salvo);
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.followup_enrollments).toHaveLength(1);
});
it("sugestão fica pendente na oportunidade aberta, sem agendar envio", async () => {
  const f = fontes(),
    id = await ficha(f, true);
  const p = await preparar({ acao: "sugerir_reativacao", negocio: id }, f);
  const salvo = await confirmar(p);
  expect(await avancar(c, p.dados, false, url)).toEqual(salvo);
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.crm_lead_reactivations).toHaveLength(1);
  expect(banco.cron_jobs).toHaveLength(0);
});
it("pausa sem soltar o dono e exige decisão própria para devolver à IA", async () => {
  const p = await preparar({ acao: "pausar_ia", conversa });
  const pausa = await confirmar(p);
  expect(await avancar(c, p.dados, false, url)).toEqual(pausa);
  expect(banco.conversations![0]!.assigned_to_user_id).toBe(usuario);
  await expect(preparar({ acao: "retirar_pausa", conversa })).rejects.toThrow("humano");
  const volta = await preparar({ acao: "devolver_atendimento", conversa });
  const final = await confirmar(volta);
  expect(await avancar(c, volta.dados, false, url)).toEqual(final);
  expect(banco.conversations![0]!.assigned_to_user_id).toBeNull();
});
it("não devolve à IA com recusa ou troca de atendente, e retira a pausa sem dono", async () => {
  banco.contacts![0]!.consent = { automated_service: { granted: false } };
  await expect(preparar({ acao: "devolver_atendimento", conversa })).rejects.toThrow();
  banco.contacts![0]!.consent = {};
  const p = await preparar({ acao: "devolver_atendimento", conversa });
  banco.conversations![0]!.assigned_to_user_id = randomUUID();
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.api_audit_log).toHaveLength(0);
  Object.assign(banco.conversations![0]!, {
    assigned_to_user_id: null,
    bot_silenced_until: "infinity",
  });
  await confirmar(await preparar({ acao: "retirar_pausa", conversa: "selecionada" }));
  expect(banco.conversations![0]!.bot_silenced_until).toBeNull();
});
