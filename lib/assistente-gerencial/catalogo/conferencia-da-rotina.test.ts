// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { ensaiarRegra } from "./ensaio-da-regra";
import { desenharFluxo } from "./rotinas";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import {
  aplicarVinculo,
  conferirRotina,
  conferirVinculo,
  proporVinculo,
} from "./conferencia-da-rotina";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 2).toString("base64") } }));
vi.mock("@/app/api/v1/automation-rules/[id]/route", () => ({ PATCH: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  fluxo = randomUUID(),
  agente = randomUUID(),
  regra = randomUUID(),
  publicada = randomUUID(),
  fv = randomUUID();
const nomes = { agente: "Recepção", regra: "Retorno", fluxo: "Visita" };
const momento = "2026-12-14T15:00:00Z";
const etiqueta = { type: "add_tag", config: { tags: ["Visita"], destino: "contato" } };
const iniciar = {
  type: "start_message_flow",
  config: { flow_pointer_id: fluxo, surface: "followup", replace_live_flow: false },
};
function cena() {
  const r = {
    id: regra,
    name: nomes.regra,
    updated_at: momento,
    is_active: false,
    trigger_event: "lead.created",
    conditions: [{ field: "contact.tags", op: "contains", value: "Visita" }],
    actions: [etiqueta] as unknown[],
  };
  const a = {
    id: agente,
    name: nomes.agente,
    paused_at: null,
    published_version_id: publicada,
    archived_at: null,
  };
  const f = {
    id: fluxo,
    name: nomes.fluxo,
    status: "active",
    surface: "followup",
    active_version_id: fv,
    draft_graph: {},
    updated_at: momento,
  };
  const dados: Record<string, Record<string, unknown>[]> = {
    ai_agents: [a],
    automation_rules: [r],
    followup_flow_pointers: [f],
    ai_agent_versions: [
      {
        agent_id: agente,
        id: publicada,
        version_number: 1,
        status: "published",
        followup: { enabled: true, flow_pointer_ids: [] },
      },
      {
        agent_id: agente,
        id: randomUUID(),
        version_number: 2,
        status: "draft",
        followup: { enabled: false, flow_pointer_ids: [fluxo] },
      },
    ],
    followup_flow_versions: [
      {
        id: fv,
        pointer_id: fluxo,
        graph: {
          nodes: [
            { id: "a", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
            {
              id: "b",
              type: "end",
              label: "Fim",
              position: { x: 100, y: 0 },
              config: { outcome: "exhausted" },
            },
          ],
          edges: [{ id: "ab", source: "a", target: "b", condition: { type: "always" } }],
        },
      },
    ],
  };
  const from = vi.fn((tabela: string) => {
    const filtros = new Map<string, unknown>();
    let unica = false,
      max = 1000;
    const q = {
      select: () => q,
      is: (k: string, v: unknown) => q.eq(k, v),
      eq: (k: string, v: unknown) => {
        filtros.set(k, v);
        return q;
      },
      order: () => q,
      limit: (n: number) => {
        max = n;
        return q;
      },
      maybeSingle: () => {
        unica = true;
        return q;
      },
      throwOnError: async () => {
        expect(filtros.get("organization_id")).toBe(org);
        const linhas = dados[tabela]!.filter((l) =>
          [...filtros].every(([k, v]) => (k === "organization_id" ? org : l[k]) === v),
        ).slice(0, max);
        return { data: unica ? (linhas[0] ?? null) : linhas };
      },
    };
    return q;
  });
  const c = { org, usuario, requestId: randomUUID(), db: { from } } as unknown as ContextoPlano;
  const propor = async () => {
    const p = (await proporVinculo(c, nomes)).dados.passos[0];
    if (p?.tipo !== "vinculo_da_regra") throw Error("sem revisão");
    return p;
  };
  return { r, a, f, dados, c, propor, from };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
it("distingue rascunho e versão publicada, superfície e execução", async () => {
  const { c, r } = cena();
  r.actions = [{ ...iniciar, config: { ...iniciar.config, surface: "atendimento" } }];
  let resposta = await conferirRotina(c, nomes);
  expect(resposta.leitura).toMatchObject({
    agente: {
      rascunho: { lista_o_fluxo: true, habilitado: false },
      publicado: { lista_o_fluxo: false, habilitado: true },
    },
    automacao: { inicia_o_fluxo: false, filtro: { etiqueta_exigida_no_contato: "Visita" } },
    followup: { rascunho: { valido: false }, publicado: { valido: true } },
    execucao_consultada: false,
    pode_preparar_vinculo_na_regra: false,
  });
  r.actions = [{ type: "start_message_flow", config: { flow_pointer_id: fluxo } }];
  resposta = await conferirRotina(c, nomes);
  expect(resposta.leitura.automacao).toMatchObject({ inicia_o_fluxo: true, ativa: false });
  expect(resposta.referencias).toHaveLength(3);
});
it("confirma uma vez pelo PATCH e verifica todas as ações salvas", async () => {
  const { c, r, propor } = cena(),
    p = await propor(),
    antes = vi.fn();
  await expect(conferirVinculo(c, p)).rejects.toThrow("mudaram");
  expect(PATCH).not.toHaveBeenCalled();
  vi.mocked(PATCH).mockImplementationOnce(async (req, ctx) => {
    expect(ctx.revisao).toEqual({ empresa: org, usuario, versao: momento, ativa: false });
    const body = await req.json();
    expect(body).toEqual({ actions: [etiqueta, iniciar] });
    r.actions = body.actions;
    r.updated_at = "2026-12-14T15:05:00Z";
    return new Response();
  });
  await aplicarVinculo(c, p, "http://localhost", antes);
  expect(await conferirVinculo(c, p)).toEqual({ id: regra, versao: r.updated_at });
  await expect(aplicarVinculo(c, p, "http://localhost", antes)).rejects.toThrow("mudaram");
  r.actions = [iniciar];
  await expect(conferirVinculo(c, p)).rejects.toThrow("mudaram");
  expect(antes).toHaveBeenCalledTimes(1);
});
it("recusa dados ambíguos e sessão de outra empresa antes de consultar", async () => {
  const { c, a, from, dados } = cena();
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: randomUUID() },
    user: { id: usuario },
  } as never);
  await expect(conferirRotina(c, nomes)).rejects.toThrow("permissão");
  expect(from).not.toHaveBeenCalled();
  dados.ai_agents!.push({ ...a, id: randomUUID() });
  await expect(conferirRotina(c, nomes)).rejects.toThrow("único recurso");
});
it("descarta versão antiga e preserva regras ativas, configurações legadas e outros destinos", async () => {
  const { c, r, f, propor } = cena(),
    p = await propor();
  f.updated_at = "2026-12-14T15:09:00Z";
  await expect(aplicarVinculo(c, p, "http://localhost", vi.fn())).rejects.toThrow("mudaram");
  r.is_active = true;
  await expect(propor()).rejects.toThrow("editor");
  r.is_active = false;
  for (const acao of [
    { type: "call_webhook", config: { secret_enc: "ficticio" } },
    { ...etiqueta, config: { ...etiqueta.config, legado: true } },
    { ...iniciar, config: { ...iniciar.config, flow_pointer_id: randomUUID() } },
  ]) {
    r.actions = [acao];
    await expect(propor()).rejects.toThrow("editor");
    expect(JSON.stringify(await conferirRotina(c, nomes))).not.toContain("ficticio");
  }
  expect(PATCH).not.toHaveBeenCalled();
});

it("ensaia o filtro e caminha pela versão publicada até a primeira espera sem executar as ações", async () => {
  const { c, r, dados } = cena();
  r.actions = [etiqueta, iniciar];
  Object.assign(r, { trigger_config: { uma_vez_por_contato: false, webhook_source_id: null } });
  dados.followup_flow_versions![0]!.graph = desenharFluxo({
    recurso: "fluxo",
    nome: "Visita",
    etapas: [{ acao: "mensagem", espera_minutos: 30, texto: "Podemos conversar amanhã?" }],
  });
  const pedido = { regra: nomes.regra, evento: null };
  const resposta = await ensaiarRegra(c, "/app", pedido);
  expect(resposta.leitura).toMatchObject({
    hoje: "regra_pausada",
    acoes_antes_do_followup: ["add_tag"],
    origem_do_desenho: "versao_publicada",
    casos: [
      { etiquetas: ["Visita"], passa_no_filtro: true },
      { etiquetas: [], passa_no_filtro: false },
    ],
    se_as_acoes_anteriores_e_a_inscricao_derem_certo: {
      etapa: { tipo: "wait", minuto: 0 },
      minutos_ate_proxima_etapa: 30,
    },
  });
  expect(resposta.referencias.map((ref) => ref.href)).toEqual([
    "/app/webhooks/automacoes/" + regra,
    "/app/ai/followups/" + fluxo,
  ]);
  r.is_active = true;
  expect(
    (
      await ensaiarRegra(c, "/app/webhooks/automacoes/" + regra, {
        regra: null,
        evento: "lead.created",
      })
    ).leitura,
  ).toMatchObject({ hoje: "tentaria_inscricao_para_quem_passar" });
  expect(PATCH).not.toHaveBeenCalled();
});
it("distingue o evento pedido de um negócio novo e não inventa um contato excluído", async () => {
  const { c, r, f, from } = cena();
  r.actions = [iniciar];
  r.is_active = true;
  const testar = (evento: string | null) => ensaiarRegra(c, "/app", { regra: nomes.regra, evento });
  expect((await testar("message.received")).leitura).toMatchObject({
    estado: "evento_nao_dispara_a_regra",
  });
  expect(from).not.toHaveBeenCalledWith("followup_flow_pointers");
  f.status = "draft";
  Object.assign(f, { active_version_id: null });
  r.conditions = [];
  expect((await testar(null)).leitura).toMatchObject({
    casos: [{ passa_no_filtro: true }, { passa_no_filtro: true }],
    hoje: "fluxo_inativo",
    origem_do_desenho: "rascunho",
  });
  r.conditions = [{ field: "lead.amount", op: "gte", value: "100" }];
  expect((await testar(null)).leitura).toMatchObject({ estado: "filtro_requer_outros_dados" });
  Object.assign(r, { trigger_config: { uma_vez_por_contato: true } });
  expect((await testar(null)).leitura).toMatchObject({
    estado: "gatilho_requer_contexto_adicional",
  });
});
it("para no efeito não ensaiado e mantém a fronteira de organização no destino", async () => {
  const { c, r, from, dados } = cena();
  const pedido = { regra: nomes.regra, evento: null };
  r.actions = [{ type: "call_webhook", config: { secret: "ficticio" } }, iniciar];
  const parcial = await ensaiarRegra(c, "/app", pedido);
  expect(parcial.leitura).toMatchObject({ percurso: { estado: "acao_fora_do_ensaio" } });
  expect(JSON.stringify(parcial)).not.toContain("ficticio");
  expect(from).not.toHaveBeenCalledWith("followup_flow_pointers");
  r.actions = [{ ...iniciar, config: { ...iniciar.config, surface: "atendimento" } }];
  expect((await ensaiarRegra(c, "/app", pedido)).leitura).toMatchObject({
    percurso: { estado: "inicia_roteiro_de_atendimento" },
  });
  r.actions = [iniciar];
  vi.mocked(requireRole)
    .mockResolvedValueOnce({ ok: true, org: { orgId: org }, user: { id: usuario } } as never)
    .mockResolvedValueOnce({ ok: false } as never);
  await expect(ensaiarRegra(c, "/app", pedido)).rejects.toThrow("permissão");
  dados.followup_flow_versions = [];
  expect((await ensaiarRegra(c, "/app", pedido)).leitura).toMatchObject({
    se_as_acoes_anteriores_e_a_inscricao_derem_certo: { estado: "desenho_invalido" },
  });
  await expect(ensaiarRegra(c, "/app", { regra: null, evento: null })).rejects.toThrow(
    "nome exato",
  );
  expect(PATCH).not.toHaveBeenCalled();
});

it("simula o filtro por funil e etapa até a espera do rascunho sem ativar a regra", async () => {
  const { c, r, f, dados } = cena();
  const funil = randomUUID(),
    etapa = randomUUID();
  dados.crm_pipelines = [{ id: funil, name: "Oficina", is_archived: false }];
  dados.crm_stages = [{ id: etapa, name: "Orçamento", pipeline_id: funil, is_archived: false }];
  Object.assign(r, { trigger_event: "lead.stage_changed", trigger_config: {}, actions: [iniciar] });
  r.conditions = [
    { field: "lead.pipeline_id", op: "eq", value: funil },
    { field: "event.to_stage_id", op: "eq", value: etapa },
  ];
  Object.assign(f, {
    active_version_id: null,
    status: "draft",
    draft_graph: desenharFluxo({
      recurso: "fluxo",
      nome: "Visita",
      etapas: [{ acao: "lembrete", espera_minutos: 90, texto: "Revisar", vence_em_dias: 1 }],
    }),
  });
  const testar = async () =>
    (await ensaiarRegra(c, "/app", { regra: nomes.regra, evento: "lead.stage_changed" })).leitura;
  expect(await testar()).toMatchObject({
    estado: "ensaio_da_configuracao",
    hoje: "regra_pausada",
    origem_do_desenho: "rascunho",
    casos: {
      funil: "Oficina",
      etapa: "Orçamento",
      passa_na_etapa: true,
      passa_em_outra_etapa: false,
      passa_em_outro_funil: false,
    },
    se_as_acoes_anteriores_e_a_inscricao_derem_certo: { minutos_ate_proxima_etapa: 90 },
  });
  r.conditions.unshift({ field: "contact.tags", op: "contains", value: "Entrada" });
  expect(await testar()).toMatchObject({
    casos: { etiqueta_exigida: "Entrada", passa_na_etapa: true, passa_sem_etiqueta: false },
  });
  dados.crm_stages![0]!.pipeline_id = randomUUID();
  await expect(testar()).rejects.toThrow("Confira o funil");
  r.conditions.push({ field: "lead.amount", op: "gte", value: "100" });
  expect(await testar()).toMatchObject({ estado: "gatilho_requer_contexto_adicional" });
  expect(PATCH).not.toHaveBeenCalled();
});
