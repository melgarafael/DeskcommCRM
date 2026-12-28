// @vitest-environment node
import type * as Progresso from "../progresso-do-plano";
import { integrarRevisao, dadosDoCatalogo } from "./integrar";
import { planoAssinado, type Plano as PlanoAssinado } from "../plano";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { it, expect, beforeEach, vi } from "vitest";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { responderComIaDaEmpresa } from "../modelo";
import { consultarApoio, fontesInbox } from "./leitura-do-apoio";
import { proporApoio } from "./apoio-da-inbox";
import {
  consultaAtendimento,
  pedidoAtendimento,
  type ConsultaAtendimento,
} from "./apoio-inbox-schema";
import { POST as decidir } from "@/app/api/v1/assistente-gerencial/plano/route";
import { avancar, revisarPendentes } from "./executar-plano";
import { planoValido } from "../assinatura-do-plano";
import type { Plano } from "./plano";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({ connect: async () => ({ query, release: vi.fn() }) }),
}));
vi.mock("@/lib/ai/agents/org-tem-automatico", () => ({ orgTemAutomatico: async () => true }));
vi.mock("@/lib/routing/eligibles", () => ({ loadEligibleAttendants: async () => [{}] }));
vi.mock("@/lib/escalacao/atendentes", () => ({
  carregarRosterDeAtendimento: async () => [
    { userId: usuario, presente: true, cargaAtual: 1, capacidade: 3 },
    { presente: false },
  ],
  podeAssumirAgora: (a: Linha) => a.presente,
}));
vi.mock("@/lib/users/nome-do-atendente", () => ({
  nomesDosAtendentesCom: async () => new Map([[usuario, "Lia"]]),
}));
vi.mock("../progresso-do-plano", async (original) => ({
  ...(await original<typeof Progresso>()),
  avancarPersistido: async (ctx: ContextoPlano, p: PlanoAssinado, sim: boolean) =>
    (await import("../executar-plano")).avancar(ctx, p.dados, sim, url),
}));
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
const telas = ["/app/ai/cases", "/app/inbox", "/app/team", "/app/templates", "/app/contacts"];
const org = randomUUID(),
  usuario = randomUUID(),
  ana = randomUUID(),
  caso = randomUUID(),
  conversa = randomUUID();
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
    uma = false;
  function executar() {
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
    select: () => q,
    or: () => q,
    then: (ok: (r: ReturnType<typeof executar>) => void) => ok(executar()),
    throwOnError: executar,
    insert: (v: Linha) => {
      rows = [linha({ ...v, id: randomUUID(), status: "pending" })];
      linhas.push(...rows);
      return q;
    },
  };
  return q;
}
const arquivos = new Map<string, Buffer>();
const db = {
  from,
  storage: {
    from: () => ({
      upload: async (path: string, b: Buffer) => {
        arquivos.set(path, b);
        return { error: null };
      },
      download: async (path: string) => ({ data: new Blob([new Uint8Array(arquivos.get(path)!)]) }),
    }),
  },
} as unknown as ContextoPlano["db"];
const c = { org, usuario, db, requestId: randomUUID() };
beforeEach(() => {
  vi.clearAllMocks();
  arquivos.clear();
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
    contacts: [linha({ name: "Ana", id: ana })],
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
        comando_da_conversa: "aguardando",
      }),
      linha({
        ...filtros,
        id: randomUUID(),
        "contacts.is_personal": true,
        is_group: false,
        comando_da_conversa: "aguardando",
      }),
      linha({
        ...filtros,
        id: randomUUID(),
        organization_id: randomUUID(),
        is_group: false,
        comando_da_conversa: "aguardando",
      }),
    ],
    agent_cases: [
      linha({
        id: caso,
        title: "Prazo",
        blocker: "entrega",
        summary: "Pedido",
        status: "awaiting_human",
        conversation_id: conversa,
      }),
    ],
    messages: [
      linha({
        conversation_id: conversa,
        direction: "inbound",
        type: "text",
        body: "Qual o prazo?",
        revoked_at: null,
      }),
      linha({
        conversation_id: conversa,
        direction: "inbound",
        type: "text",
        body: "Removida",
        revoked_at: "ontem",
      }),
    ],
    message_templates: [
      linha({
        id: randomUUID(),
        title: "Prazo",
        body: "Entrega em {{dias}} dias.",
        owner_user_id: null,
      }),
      linha({ id: randomUUID(), body: "Pessoal", owner_user_id: usuario }),
    ],
    conversation_drafts: [],
    agent_case_events: [],
    api_audit_log: [],
  };
});
async function query(sql: string, args: unknown[] = []) {
  if (["begin", "commit", "rollback"].includes(sql)) return {};
  expect(args.slice(0, 2)).toEqual([org, caso]);
  if (sql.includes("for update")) return { rowCount: 1 };
  if (sql.startsWith("select id from agent_case_events"))
    return { rowCount: banco.agent_case_events!.length, rows: banco.agent_case_events };
  if (sql.includes("agent_inbox_items")) return { rowCount: 1 };
  if (sql.includes("agent_case_events")) {
    const fecha = sql.includes("update agent_cases");
    if (fecha) banco.agent_cases![0]!.status = "resolved";
    banco.agent_case_events!.push(
      linha({
        id: randomUUID(),
        case_id: caso,
        body: args[fecha ? 4 : 2],
        kind: "agent_noted",
        actor_kind: "agent",
      }),
    );
    return { rowCount: 1 };
  }
  throw Error(sql);
}
const fontes = () => fontesInbox(new Set([conversa]), new Map(), conversa);
const ler = (q: ConsultaAtendimento, f = fontes()) =>
  consultarApoio(c, consultaAtendimento.parse(q), telas, f);
const texto = "Deixe para eu revisar uma resposta para Ana avisando que entregamos em dois dias.";
const resposta = "Entregamos em dois dias.";
const pedido = { acao: "rascunho_inbox", texto: resposta, preenchimento: null, conversa } as const;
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
    const r = await chamar("consultar_atendimento", {
      consulta: { fonte: "listar", pessoa: "Ana", situacao: null },
    });
    expect(r).toMatchObject({ conversas: [{ conversa }] });
    if (modo === "orientar") expect(tools!.revisar_apoio_inbox).toBeUndefined();
    else
      expect(await chamar("revisar_apoio_inbox", { pedido })).toEqual({
        estado: "aguardando_confirmacao",
      });
    return {
      result: {
        text:
          modo === "orientar"
            ? "Confira o prazo antes de responder."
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

it("distingue um atendente sem nome de uma conversa sem atendente", async () => {
  const alvo = banco.conversations![0]!;
  Object.assign(alvo, { assigned_to_user_id: randomUUID(), assigned_to_user_name: null });
  const atendente = "Atendente atribuído, nome indisponível";
  expect(await ler({ fonte: "listar", pessoa: null, situacao: null })).toMatchObject({
    conversas: [{ atendente }],
  });
  expect(await ler({ fonte: "conversa", conversa: "selecionada" })).toMatchObject({ atendente });
  Object.assign(alvo, { assigned_to_user_id: null, assigned_to_user_name: "Nome anterior" });
  expect(await ler({ fonte: "conversa", conversa: "selecionada" })).toMatchObject({
    atendente: null,
  });
});

it("limita contagem e histórico e não aceita referência arbitrária", async () => {
  expect(await ler({ fonte: "contar", pessoa: null, situacao: null })).toMatchObject({ total: 1 });
  expect(await ler({ fonte: "conversa", conversa: "selecionada" })).toMatchObject({
    pessoa: "Ana",
  });
  expect(await ler({ fonte: "historico", conversa })).toMatchObject({
    mensagens: [{ texto: "Qual o prazo?" }],
  });
  await expect(ler({ fonte: "historico", conversa: randomUUID() })).rejects.toThrow();
  expect(await ler({ fonte: "fila" })).toMatchObject({ na_fila: 1, elegiveis: 1 });
  expect(await ler({ fonte: "disponiveis" })).toMatchObject({
    total: 1,
    atendentes: [{ nome: "Lia" }],
  });
  await expect(
    consultarApoio(c, { fonte: "disponiveis" }, ["/app/inbox"], fontes()),
  ).rejects.toThrow();
});
it("a janela e a proposta direta guardam o mesmo rascunho só após confirmação", async () => {
  expect((await janela("orientar", texto)).plano).toBeUndefined();
  const recebido = planoAssinado.parse((await janela("preparar", texto)).plano);
  expect(planoValido(recebido, org, usuario)).toBe(true);
  const plano = { dados: dadosDoCatalogo(recebido.dados) };
  const p = await proporApoio(c, pedidoAtendimento.parse(pedido), fontes());
  const primeiro = plano.dados.passos[0];
  if (!primeiro || !("efeito" in primeiro)) throw new Error("Faltou o efeito para revisão");
  expect(primeiro.efeito).toEqual(
    p.dados.passos[0]!.tipo === "apoio_inbox" ? p.dados.passos[0]!.efeito : null,
  );
  expect(banco.conversation_drafts).toHaveLength(0);
  const salvo = await confirmar(plano);
  expect(salvo.dados.conferidos[0]!.id).toEqual(banco.conversation_drafts![0]!.id);
  expect(await avancar(c, plano.dados, false, url)).toEqual(salvo);
  expect(banco.conversation_drafts).toHaveLength(1);
  expect(banco.messages).toHaveLength(2);
  banco.api_audit_log![0]!.actor_user_id = randomUUID();
  await expect(avancar(c, plano.dados, false, url)).rejects.toThrow();
});
it("rejeita destino alterado e suporte de leitura", async () => {
  const p = await proporApoio(c, pedido, fontes());
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(new Response() as never);
  await expect(confirmar(p)).rejects.toThrow();
  banco.conversations![0]!.last_inbound_at = "agora";
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.conversation_drafts).toHaveLength(0);
});
it("preenche apenas modelo compartilhado e bloqueia lacuna ou alteração entre consulta e clique", async () => {
  const f = fontes();
  const r = await ler({ fonte: "respostas" }, f);
  if (!("respostas" in r) || !r.respostas) throw Error("Faltam as respostas compartilhadas");
  expect(r.respostas).toHaveLength(1);
  const q = { fonte: "preencher", conversa, modelo: r.respostas[0]!.modelo } as const;
  expect(await ler({ ...q, valores: [] }, f)).toMatchObject({ preenchimento: null });
  const pronto = await ler({ ...q, valores: [{ chave: "dias", valor: "2" }] }, f);
  if (!("preenchimento" in pronto)) throw Error();
  expect(pronto.texto).toBe("Entrega em 2 dias.");
  const p = await proporApoio(
    c,
    { ...pedido, texto: null, preenchimento: pronto.preenchimento },
    f,
  );
  banco.message_templates![0]!.body = "Outro";
  await expect(confirmar(p)).rejects.toThrow();
});
it.each(["anotar_caso", "resolver_caso"] as const)(
  "confere evento e estado em %s",
  async (acao) => {
    const f = fontes(),
      q = { acao, conversa, caso, nota: "Prazo confirmado" };
    await expect(proporApoio(c, q, f)).rejects.toThrow();
    expect(await ler({ fonte: "casos_da_conversa", conversa }, f)).toMatchObject({
      casos: [{ caso }],
    });
    expect(await ler({ fonte: "caso", conversa, caso }, f)).toMatchObject({ titulo: "Prazo" });
    const p = await proporApoio(c, q, f);
    const salvo = await confirmar(p);
    expect(await avancar(c, p.dados, false, url)).toEqual(salvo);
    expect(banco.agent_case_events).toHaveLength(1);
    expect(banco.agent_cases![0]!.status).toBe(
      acao === "anotar_caso" ? "awaiting_human" : "resolved",
    );
    await expect(confirmar(p)).rejects.toThrow();
  },
);
it("recusa arquivo inválido antes de avançar, relê bytes privados e detecta troca", async () => {
  const plano = await proporApoio(c, { acao: "arquivo_inbox", conversa }, fontes());
  const enviar = (dados: string, p = plano) => {
    const form = new FormData();
    form.append("pedido", JSON.stringify({ acao: "confirmar", plano: integrarRevisao(p) }));
    form.append("arquivo", new File([dados], "particular.pdf", { type: "application/pdf" }));
    return decidir(new Request(url, { method: "POST", body: form }));
  };
  expect((await enviar("não é PDF")).status).toBe(422);
  expect((await enviar("%PDF-1.4", await proporApoio(c, pedido, fontes()))).status).toBe(422);
  expect(arquivos.size).toBe(0);
  const r = await enviar("%PDF-1.4\n%%EOF");
  expect(r.status).toBe(200);
  const resultado = await r.json();
  expect(resultado.meta.saldo).toBe("conferido");
  const path = resultado.data.dados.conferidos[0].arquivo;
  expect(path.startsWith(org + "/" + conversa + "/out-")).toBe(true);
  expect(arquivos.size).toBe(1);
  expect(JSON.stringify(banco.api_audit_log)).not.toContain("particular");
  arquivos.set(path, Buffer.from("modificado"));
  await expect(avancar(c, plano.dados, false, url)).rejects.toThrow();
});

it("limita o diagnóstico aos turnos da conversa e omite conteúdo e erros livres", async () => {
  const q = { fonte: "turnos_da_ia" as const, conversa: "selecionada" as const };
  vi.mocked(requireRole).mockImplementation(async (role) =>
    role === "admin"
      ? ({ ok: false } as never)
      : ({
          ok: true,
          org: { orgId: org, role: "manager" },
          user: { id: usuario, idioma: "pt-BR" },
        } as never),
  );
  await expect(ler(q)).rejects.toThrow(/administrador/);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "admin" },
    user: { id: usuario, idioma: "pt-BR" },
  } as never);
  const t = linha({
    conversation_id: conversa,
    contact_id: ana,
    status: "failed",
    is_dry_run: false,
    abort_reason: "não expor",
    error_code: "falha_interna",
    error_message: "não expor",
    ferramentas: [
      { nome: "ver_agenda", estado: "bloqueada", erro: "não expor", codigo: "sem_acesso" },
    ],
  });
  banco.agent_turn_traces = [
    t,
    { ...t, is_dry_run: true },
    { ...t, conversation_id: randomUUID() },
    { ...t, organization_id: randomUUID() },
  ];
  const r = await ler(q);
  expect(r).toMatchObject({
    turnos: [
      {
        situacao: "failed",
        erro: "falha_interna",
        interrupcao: null,
        ferramentas: [{ nome: "ver_agenda", estado: "bloqueada", codigo: "sem_acesso" }],
      },
    ],
  });
  expect(JSON.stringify(r)).not.toContain("não expor");
  banco.conversations![0]!.contacts = { is_personal: true };
  await expect(ler(q)).rejects.toThrow();
});
