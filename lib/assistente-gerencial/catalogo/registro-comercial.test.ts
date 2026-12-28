// @vitest-environment node
import { integrarRevisao, dadosDoCatalogo } from "./integrar";
import { planoAssinado } from "../plano";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { it, expect, beforeEach, vi } from "vitest";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { retomarLeadHandler } from "@/app/api/v1/leads/_handler";
import { responderComIaDaEmpresa } from "../modelo";
import { consultarRegistro, type RegistrosConsultados } from "./leitura-do-registro";
import { proporRegistro } from "./revisao-do-registro";
import type { AjusteRegistro, ConsultaRegistro } from "./registro-comercial-schema";
import { consultarTarefas, type TarefasConsultadas } from "./tarefas-da-equipe";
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
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/leads/reactivation", () => ({ encerraPropostaDeReativacao: vi.fn() }));
vi.mock("@/lib/financeiro/recorrencia-do-fecho", () => ({ moveARecorrenciaNoFecho: vi.fn() }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ retomarLeadHandler: vi.fn() }));
vi.mock("@/app/api/v1/team/assignable/route", () => ({
  GET: async () => Response.json({ data: [{ user_id: usuario, full_name: "Lia" }] }),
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
const telas = ["/app/contacts", "/app/inbox", "/app/tasks", "/app/kanban"];
const org = randomUUID(),
  usuario = randomUUID(),
  ana = randomUUID(),
  bia = randomUUID(),
  lead = randomUUID(),
  etapa = randomUUID(),
  ganho = randomUUID(),
  perda = randomUUID(),
  funil = randomUUID(),
  tarefa = randomUUID(),
  conversa = randomUUID();
const url = "http://localhost/api/v1/assistente-gerencial/plano";
type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>, corrida: boolean;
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
    patch: Linha | undefined,
    remover = false,
    uma = false;
  function executar() {
    if (patch)
      for (const x of rows) {
        Object.assign(x, patch, { updated_at: new Date().toISOString() });
        if (nome === "crm_leads" && patch.stage_id)
          x.status = patch.stage_id === ganho ? "won" : "lost";
      }
    if (remover) banco[nome] = linhas!.filter((x) => !rows.includes(x));
    if (uma && rows.length > 1) throw Error("Mais de uma linha");
    return { data: structuredClone(uma ? (rows[0] ?? null) : rows), error: null };
  }
  const q = {
    eq: (k: string, v: unknown) => {
      rows = rows.filter(
        (x) => (k === "metadata->>papel" ? ((x.metadata as Linha).papel ?? null) : x[k]) === v,
      );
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
    then: (ok: (r: ReturnType<typeof executar>) => void) => ok(executar()),
    throwOnError: executar,
    insert: (v: Linha) => {
      rows = [linha({ ...v, id: randomUUID(), status: "pending" })];
      linhas.push(...rows);
      return q;
    },
    update: (v: Linha) => {
      if (corrida) linhas[0]!.updated_at = "mudou";
      patch = v;
      return q;
    },
    delete: () => {
      if (corrida) linhas[0]!.updated_at = "mudou";
      remover = true;
      return q;
    },
  };
  return q;
}
const rpc = vi.fn(async () => ({ data: null, error: null }));
const db = { from, rpc } as unknown as ContextoPlano["db"];
const c = { org, usuario, db, requestId: randomUUID() };
beforeEach(() => {
  vi.clearAllMocks();
  corrida = false;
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
  vi.mocked(retomarLeadHandler).mockImplementation(async (_db, ctx, id, input) => {
    const original = banco.crm_leads!.find((x) => x.id === id)!;
    const nova = {
      ...original,
      id: randomUUID(),
      stage_id: input?.stage_id,
      status: "open",
      source: "retomada",
      retomado_de_lead_id: id,
    };
    banco.crm_leads!.push(nova);
    await audit({
      organizationId: ctx.organization_id,
      actorUserId: ctx.actor.id,
      action: "lead.created",
      resourceType: "crm_lead",
      resourceId: nova.id,
      requestId: ctx.requestId,
    });
    return nova as never;
  });
  const base = {
    is_personal: false,
    is_anonymized: false,
    is_merged_into: null,
    tags: ["visita"],
    email: "privado@example.org",
    phone_number: null,
    birthdate: null,
  };
  const fase = { pipeline_id: funil, is_archived: false, is_won: false, is_lost: false };
  banco = {
    organizations: [{ id: org, settings: { canonical_conversation_tags: ["vip"] } }],
    contacts: [linha({ ...base, name: "Ana", id: ana }), linha({ ...base, name: "Bia", id: bia })],
    crm_tasks: [
      linha({
        id: tarefa,
        title: "Visita da Ana",
        status: "pending",
        priority: "medium",
        assigned_to: usuario,
        contact_id: ana,
        lead_id: lead,
        recurrence: null,
        recurrence_source_id: null,
        demanda_id: null,
        due_date: null,
      }),
    ],
    crm_leads: [
      linha({
        ...filtros,
        id: lead,
        title: "Projeto",
        status: "open",
        pipeline_id: funil,
        stage_id: etapa,
        contact_id: ana,
        owner_user_id: usuario,
        tags: [],
        value_cents: 9000,
        currency: "BRL",
      }),
    ],
    crm_pipelines: [linha({ id: funil, name: "Vendas", is_archived: false, settings: {} })],
    crm_stages: [
      linha({ ...fase, name: "Orçamento", id: etapa }),
      linha({ ...fase, id: ganho, is_won: true, name: "Ganho" }),
      linha({ ...fase, id: perda, is_lost: true, name: "Perdido" }),
    ],
    conversations: [
      linha({
        ...filtros,
        id: conversa,
        contact_id: ana,
        contacts: { is_personal: false },
        tags: ["visita"],
        channel: "web",
        status: "open",
      }),
    ],
    crm_lead_links: [],
    contact_field_proposals: [],
    api_audit_log: [],
  };
});
const texto = "Apague de vez a tarefa Visita da Ana.";
const ficha = { fonte: "contato", pessoa: "Ana", negocio: null } as const;
const card = { fonte: "negocio", pessoa: "Ana", negocio: "Projeto", situacao: null } as const;
const filtro = { de: "equipe", pessoa: null, titulo: null, situacao: "abertas" } as const;
type Acao = AjusteRegistro["acao"];
const casos: [Acao, string][] = [
  ["marcar", "Marque a Ana como VIP."],
  ["participante", "Vincule a Bia ao Projeto da Ana como pagadora."],
  ["encerrar_negocio", "Perdi o Projeto da Ana por preço."],
  ["retomar_negocio", "Abra uma nova tentativa do Projeto da Ana."],
  ["apagar_tarefa", texto],
  ["propor_dado", "Ana informou ana@example.org. Sugira esse e-mail."],
];
async function pedidoDoCaso(
  acao: Acao,
  ler: (q: ConsultaRegistro) => Promise<string>,
  lerTarefa: () => Promise<string>,
): Promise<AjusteRegistro> {
  if (acao === "apagar_tarefa") return { acao, referencia: await lerTarefa() };
  if (acao === "propor_dado")
    return { acao, referencia: await ler(ficha), campo: "email", valor: "ana@example.org" };
  if (acao === "marcar")
    return { acao, referencia: await ler(ficha), adicionar: ["VIP"], remover: [] };
  const referencia = await ler(card);
  if (acao === "participante")
    return {
      acao,
      referencia,
      modo: "vincular",
      papel: "pagadora",
      contato: await ler({ ...ficha, pessoa: "Bia" }),
    };
  if (acao === "encerrar_negocio") return { acao, referencia, resultado: "lost", motivo: "preço" };
  return { acao, referencia, etapa: null };
}
async function consultar(q: ConsultaRegistro, refs: RegistrosConsultados) {
  const r = await consultarRegistro(c, q, telas, refs, conversa);
  if (!("referencia" in r) || !r.referencia) throw Error("Falta referência");
  return r.referencia;
}
async function preparar(acao: Acao, msg = "") {
  const refs: RegistrosConsultados = new Map(),
    tarefas: TarefasConsultadas = new Map();
  const pedido = await pedidoDoCaso(
    acao,
    (q) => consultar(q, refs),
    async () => (await consultarTarefas(c, filtro, tarefas)).tarefas[0]!.referencia!,
  );
  return proporRegistro(c, pedido, refs, tarefas, msg);
}
async function confirmar(p: Plano) {
  expect(planoValido(integrarRevisao(p), org, usuario)).toBe(true);
  await revisarPendentes(c, p.dados, false);
  return avancar(c, p.dados, true, url);
}
async function janela(modo: string, acao: Acao, msg: string, body?: unknown) {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools, messages }) => {
    expect(messages.at(-1)?.content).toEqual(msg);
    const op = { toolCallId: randomUUID(), messages: [], context: {} };
    const chamar = async (nome: string, valor: unknown) => {
      const t = tools![nome]!;
      if (!(t.inputSchema instanceof z.ZodType)) throw Error("Falta esquema");
      return t.execute!(t.inputSchema.parse(valor) as never, op);
    };
    if (acao === "marcar") {
      const r = await chamar("consultar_registro_comercial", { consulta: { fonte: "marcadores" } });
      expect(r).toMatchObject({
        marcadores: expect.arrayContaining([
          expect.objectContaining({ marcador: "vip", oficial: true }),
        ]),
      });
    }
    const pedido = await pedidoDoCaso(
      acao,
      async (consulta) => {
        const r = (await chamar("consultar_registro_comercial", { consulta })) as {
          referencia: string;
        };
        expect(JSON.stringify(r)).not.toContain("privado@example.org");
        expect(r.referencia).toBeTruthy();
        return r.referencia;
      },
      async () => {
        const r = (await chamar("consultar_tarefas_da_equipe", filtro)) as Awaited<
          ReturnType<typeof consultarTarefas>
        >;
        return r.tarefas[0]!.referencia!;
      },
    );
    if (modo === "orientar") expect(tools!.revisar_registro_comercial).toBeUndefined();
    else
      expect(await chamar("revisar_registro_comercial", { pedido })).toEqual({
        estado: "aguardando_confirmacao",
      });
    return {
      result: {
        text:
          modo === "orientar"
            ? "Confira a tarefa antes de apagar."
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
          caminho: "/app/tasks",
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
it.each(casos)("confere %s na ferramenta direta, janela e retomada", async (acao, msg) => {
  if (acao === "retomar_negocio")
    Object.assign(banco.crm_leads![0]!, { status: "lost", stage_id: perda, lost_reason: "preço" });
  const antes = structuredClone(banco);
  const direto = await preparar(acao, msg);
  expect((await janela("orientar", acao, msg)).plano).toBeUndefined();
  const recebido = planoAssinado.parse((await janela("preparar", acao, msg)).plano);
  expect(planoValido(recebido, org, usuario)).toBe(true);
  const plano = { dados: dadosDoCatalogo(recebido.dados) };
  expect(plano.dados.passos).toEqual([{ ...direto.dados.passos[0], operacao: expect.any(String) }]);
  expect(banco).toEqual(antes);
  const salvo = await confirmar(plano);
  expect(salvo.dados.conferidos).toHaveLength(1);
  expect(await avancar(c, plano.dados, false, url)).toEqual(salvo);
  expect(banco.api_audit_log).toHaveLength(1);
  if (acao === "marcar") {
    expect(banco.contacts![0]!.tags).toEqual(["visita", "vip"]);
    expect(rpc).toHaveBeenCalledWith(
      "emit_event",
      expect.objectContaining({ p_event_type: "contact.tag_added", p_organization_id: org }),
    );
  }
  if (acao === "apagar_tarefa") expect(banco.crm_tasks).toEqual([]);
  if (acao === "propor_dado") {
    expect(banco.contacts).toEqual(antes.contacts);
    expect(banco.contact_field_proposals![0]).toMatchObject({
      campo: "email",
      valor_proposto: "ana@example.org",
      status: "pending",
    });
  }
  if (acao === "participante")
    expect(banco.crm_lead_links![0]).toMatchObject({
      target_id: bia,
      metadata: { papel: "pagadora" },
    });
  if (acao === "encerrar_negocio")
    expect(banco.crm_leads![0]).toMatchObject({ status: "lost", lost_reason: "price" });
  if (acao === "retomar_negocio") {
    expect(banco.crm_leads![0]).toEqual(antes.crm_leads![0]);
    expect(banco.crm_leads![1]).toMatchObject({
      status: "open",
      retomado_de_lead_id: lead,
      stage_id: etapa,
    });
    await expect(confirmar(plano)).rejects.toThrow();
  }
  banco.api_audit_log![0]!.actor_user_id = randomUUID();
  await expect(avancar(c, plano.dados, false, url)).rejects.toThrow();
});
it.each(casos)(
  "não escreve %s por suporte de leitura ou ao trocar de organização",
  async (acao, msg) => {
    if (acao === "retomar_negocio") banco.crm_leads![0]!.status = "won";
    const p = await preparar(acao, msg);
    const antes = structuredClone(banco);
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      new Response(null, { status: 403 }) as never,
    );
    await expect(confirmar(p)).rejects.toThrow("permissão");
    await expect(avancar({ ...c, org: randomUUID() }, p.dados, true, url)).rejects.toThrow();
    expect(banco).toEqual(antes);
  },
);
it.each(["apagar_tarefa", "marcar", "encerrar_negocio"] as const)(
  "recusa concorrência durante a escrita de %s",
  async (acao) => {
    const p = await preparar(acao);
    corrida = true;
    await expect(confirmar(p)).rejects.toThrow();
    expect(audit).not.toHaveBeenCalled();
    expect(banco.crm_tasks).toHaveLength(1);
    expect(banco.crm_leads![0]!.status).toBe("open");
    expect(banco.contacts![0]!.tags).toEqual(["visita"]);
  },
);
it("consulta marcadores, ficha e negócio sem expor dados privados ou homônimos", async () => {
  banco.conversations!.push(linha({ ...filtros, "contacts.is_personal": true, tags: ["pessoal"] }));
  const refs = new Map();
  const lista = await consultarRegistro(c, { fonte: "marcadores" }, telas, refs, null);
  expect(lista.marcadores).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ marcador: "visita", conversas: 1 }),
      expect.objectContaining({ marcador: "vip", oficial: true }),
    ]),
  );
  expect(JSON.stringify(lista)).not.toContain("pessoal");
  expect(await consultarRegistro(c, card, telas, refs, null)).toMatchObject({
    etapa: "Orçamento",
    responsavel: "Lia",
    valor_centavos: 9000,
  });
  await expect(consultarRegistro(c, card, ["/app/contacts"], refs, null)).rejects.toThrow();
  banco.contacts!.push({ ...banco.contacts![0], id: randomUUID() });
  await expect(consultar(ficha, refs)).rejects.toThrow();
  expect(
    await consultarRegistro(c, { ...ficha, negocio: "Projeto" }, telas, refs, null),
  ).toMatchObject({ nome: "Ana", tem_email: true });
});
it("impede referências inventadas, perda sem motivo, vínculo do principal e sugestão inventada", async () => {
  const refs = new Map(),
    referencia = await consultar(card, refs),
    contato = await consultar(ficha, refs);
  const negar = (q: AjusteRegistro) =>
    expect(proporRegistro(c, q, refs, new Map(), "")).rejects.toThrow();
  await negar({ acao: "encerrar_negocio", referencia, resultado: "lost", motivo: null });
  await negar({ acao: "participante", referencia, contato, modo: "vincular", papel: null });
  await negar({
    acao: "propor_dado",
    referencia: contato,
    campo: "email",
    valor: "ana@example.org",
  });
  await negar({ acao: "apagar_tarefa", referencia: tarefa });
  expect(audit).not.toHaveBeenCalled();
});
it("preserva a grafia do motivo do funil e verifica as opções de novo ao confirmar", async () => {
  banco.crm_pipelines![0]!.settings = { lost_reasons: ["Preço"] };
  const leitura = await consultarRegistro(c, card, telas, new Map(), conversa);
  expect(leitura).toMatchObject({
    motivos_de_perda: [{ valor: "Preço", nome: "Preço" }, { valor: "other" }],
  });
  const p = await preparar("encerrar_negocio");
  expect(p.dados.passos[0]).toMatchObject({ efeito: { motivo: "Preço" } });
  banco.crm_pipelines![0]!.settings = { lost_reasons: ["Prazo"] };
  await expect(confirmar(p)).rejects.toThrow();
  await expect(preparar("encerrar_negocio")).rejects.toThrow(/Prazo/);
  expect(banco.crm_leads![0]!.status).toBe("open");
  expect(audit).not.toHaveBeenCalled();
});

it("não aplica telefone na ficha vazia e não duplica sugestão", async () => {
  banco.organizations![0]!.settings = { crm: { telefone_de_ficha_vazia: true } };
  const refs = new Map(),
    referencia = await consultar(ficha, refs),
    valor = "+5511999990000";
  const p = await proporRegistro(
    c,
    { acao: "propor_dado", referencia, campo: "phone_number", valor },
    refs,
    new Map(),
    valor,
  );
  await confirmar(p);
  expect(banco.contacts![0]!.phone_number).toBeNull();
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.contact_field_proposals).toHaveLength(1);
});
it.each([card, { fonte: "conversa_selecionada" } as const])(
  "altera somente o alvo consultado %j",
  async (q) => {
    const refs = new Map(),
      referencia = await consultar(q, refs);
    await confirmar(
      await proporRegistro(
        c,
        { acao: "marcar", referencia, adicionar: ["vip"], remover: [] },
        refs,
        new Map(),
        "",
      ),
    );
    const alvo = q.fonte === "negocio" ? banco.crm_leads : banco.conversations;
    expect(alvo![0]!.tags).toContain("vip");
    expect(banco.contacts![0]!.tags).toEqual(["visita"]);
  },
);
it("muda o papel do participante e desfaz apenas o vínculo adicional", async () => {
  await confirmar(await preparar("participante"));
  const refs = new Map(),
    referencia = await consultar(card, refs),
    contato = await consultar({ ...ficha, pessoa: "Bia" }, refs);
  const alterar = (papel: string | null) =>
    proporRegistro(
      c,
      { acao: "participante", referencia, contato, modo: papel ? "vincular" : "desligar", papel },
      refs,
      new Map(),
      "",
    );
  await confirmar(await alterar("Diretora"));
  expect(banco.crm_lead_links).toHaveLength(1);
  expect(banco.crm_lead_links![0]!.metadata).toEqual({ papel: "Diretora" });
  await confirmar(await alterar(null));
  expect(banco.crm_lead_links).toHaveLength(0);
  expect(banco.crm_leads![0]!.contact_id).toBe(ana);
});
it("confere a etapa de ganho e preserva o motivo escolhido", async () => {
  const refs = new Map(),
    referencia = await consultar(card, refs);
  await confirmar(
    await proporRegistro(
      c,
      { acao: "encerrar_negocio", referencia, resultado: "won", motivo: "Prazo" },
      refs,
      new Map(),
      "",
    ),
  );
  expect(banco.crm_leads![0]).toMatchObject({
    stage_id: ganho,
    status: "won",
    won_reason: "Prazo",
  });
});
it("retirar o marcador não dispara o evento de adição", async () => {
  const refs = new Map(),
    referencia = await consultar(ficha, refs);
  await confirmar(
    await proporRegistro(
      c,
      { acao: "marcar", referencia, adicionar: [], remover: ["Visita"] },
      refs,
      new Map(),
      "",
    ),
  );
  expect(banco.contacts![0]!.tags).toEqual([]);
  expect(rpc).not.toHaveBeenCalled();
});
it("uma tarefa invisível ou de série não oferece referência para apagar", async () => {
  const original = banco.crm_tasks![0]!;
  banco.crm_tasks!.push(
    { ...original, id: randomUUID(), organization_id: randomUUID() },
    { ...original, id: randomUUID(), demanda_id: randomUUID() },
  );
  original.recurrence_source_id = randomUUID();
  const tarefas = new Map(),
    r = await consultarTarefas(c, filtro, tarefas);
  expect(r.tarefas).toHaveLength(1);
  expect(tarefas.size).toBe(0);
});
