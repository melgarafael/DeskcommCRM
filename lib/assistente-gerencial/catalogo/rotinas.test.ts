// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { evaluateConditions } from "@/lib/automation/conditions";
import { processNode } from "@/lib/followup/node-handlers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { POST as gravar } from "@/app/api/v1/ai/followup-flows/route";
import { POST as regra } from "@/app/api/v1/automation-rules/route";
import { PATCH as atualizarFluxo } from "@/app/api/v1/ai/followup-flows/[id]/route";
import { alterarEspera, proporEspera } from "./espera-do-fluxo";
import { ensaiarRegra } from "./ensaio-da-regra";
import { ensaiarFluxo } from "./ensaio-do-fluxo";
import { avancar, revisarPendentes } from "./executar-plano";
import {
  desenharFluxo,
  montarRegra,
  ordenarRotina,
  proporRotina,
  reunirRascunhosDoPedido,
  verificarRascunho,
} from "./rotinas";
import { pedidoDeRotina, type Rotina, type PedidoDeRotina } from "./plano";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));
vi.mock("@/app/api/v1/leads/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/automation-rules/[id]/route", () => ({ PATCH: vi.fn() }));
vi.mock("@/app/api/v1/automation-rules/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/ai/followup-flows/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/ai/followup-flows/[id]/route", () => ({ PATCH: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  requestId = randomUUID();
const versao = "2026-12-01T00:00:00Z";
const fluxo = {
  recurso: "fluxo",
  nome: "Pós-venda",
  etapas: [
    { acao: "lembrete", texto: "Conferir instalação", espera_minutos: 30, vence_em_dias: 0 },
  ],
} satisfies Rotina;
const vendedor = {
  recurso: "agente",
  nome: "Comercial",
  instrucoes: "Ajude a escolher a data sem prometer horários.",
  fluxo: fluxo.nome,
} satisfies Rotina;
const gatilho = {
  recurso: "automacao",
  nome: "Venda",
  evento: "lead.won",
  etiqueta: "instalacao",
  efeito: { acao: "iniciar", fluxo: fluxo.nome },
} satisfies Rotina;
const pedido = (...recursos: Rotina[]): PedidoDeRotina => ({
  objetivo: "Acompanhar instalação",
  recursos,
});
function tabela() {
  const m = () => vi.fn().mockReturnThis();
  return {
    select: m(),
    in: m(),
    maybeSingle: m(),
    order: m(),
    not: m(),
    eq: m(),
    ilike: m(),
    is: m(),
    single: m(),
    limit: m(),
    throwOnError: vi.fn(async (): Promise<{ data: unknown; count?: number }> => ({ data: [] })),
  };
}
function preparar() {
  const f = tabela(),
    a = tabela(),
    r = tabela();
  const funis = tabela(),
    etapas = tabela();
  const canais = tabela();
  const fila = tabela();
  const tabelas = {
    event_log: fila,
    channel_sessions: canais,
    followup_flow_pointers: f,
    automation_rules: r,
    ai_agents: a,
    crm_pipelines: funis,
    crm_stages: etapas,
  };
  const db = { from: (t: keyof typeof tabelas) => tabelas[t] } as unknown as ContextoPlano["db"];
  vi.mocked(createClient).mockResolvedValue(db);
  return { f, a, r, funis, etapas, canais, fila, c: { db, org, usuario, requestId } };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});

const troca = { nome: fluxo.nome, rotulo: null, minutos_atuais: 30, novos_minutos: 120 };
function salvo() {
  return {
    id: randomUUID(),
    name: fluxo.nome,
    updated_at: versao,
    draft_graph: desenharFluxo(fluxo),
  };
}
it("ensaia pelo relógio do motor e interrompe quando precisa de um envio", () => {
  const a = ensaiarFluxo(desenharFluxo(fluxo));
  expect(a.estado).toBe("chegou_ao_fim");
  expect(a.passos.map((s) => s.minuto)).toEqual([0, 0, 30, 30]);
  const mensagem = desenharFluxo({
    ...fluxo,
    etapas: [{ acao: "mensagem", espera_minutos: 12, texto: "Olá!" }],
  });
  expect(ensaiarFluxo(mensagem)).toMatchObject({
    estado: "parcial_requer_turno_externo",
    passos: [{ tipo: "trigger" }, { tipo: "wait" }, { tipo: "action", minuto: 12 }],
  });
  expect(ensaiarFluxo({ ...mensagem, edges: [] }).estado).toBe(
    "parcial_conexao_ausente_ou_condicional",
  );
});
it("conserva posições, rótulo manual e configuração da espera, revê a versão e relê o desenho inteiro", async () => {
  const { f, c } = preparar(),
    linha = salvo();
  const no = linha.draft_graph.nodes[1]!;
  if (no.type !== "wait" || no.config.mode !== "fixed") throw Error();
  no.config.immune_to_reply = true;
  no.position = { x: 127, y: -54 };
  no.label = "Aguardar contato";
  const depois = structuredClone(linha.draft_graph);
  const espera = depois.nodes[1]!;
  if (espera.type !== "wait" || espera.config.mode !== "fixed") throw Error();
  espera.config.duration_ms = 7200000;
  expect(alterarEspera(linha.draft_graph, no.id, 120)).toEqual(depois);
  f.throwOnError.mockResolvedValue({ data: [linha] });
  const plano = await proporEspera(c, "", troca);
  expect(atualizarFluxo).not.toHaveBeenCalled();
  const alterada = { ...linha, updated_at: "2026-12-02T00:00:00Z" };
  f.throwOnError.mockResolvedValueOnce({ data: [alterada] });
  await expect(avancar(c, plano.dados, true, "http://localhost")).rejects.toThrow("mudaram");
  expect(atualizarFluxo).not.toHaveBeenCalled();
  vi.mocked(atualizarFluxo).mockResolvedValue(new Response(null, { status: 409 }));
  await expect(avancar(c, plano.dados, true, "http://localhost")).rejects.toThrow("mudaram");
  const [req, ctx] = vi.mocked(atualizarFluxo).mock.calls[0]!;
  expect(req.headers.get("X-Draft-Version")).toBe(versao);
  expect(await req.json()).toEqual({ draft_graph: depois });
  expect(ctx.revisao).toEqual({ empresa: org, usuario });
  await expect(avancar(c, plano.dados, false, "http://localhost")).rejects.toThrow("mudaram");
  f.throwOnError.mockResolvedValueOnce({ data: [{ ...alterada, draft_graph: depois }] });
  expect((await avancar(c, plano.dados, false, "http://localhost")).dados.conferidos).toEqual([
    { id: linha.id, versao: alterada.updated_at },
  ]);
  expect(atualizarFluxo).toHaveBeenCalledTimes(1);
  expect(f.eq).toHaveBeenCalledWith("organization_id", org);
  expect(f.is).toHaveBeenCalledWith("active_version_id", null);
});
it("pede esclarecimento com esperas iguais e protege fluxos sem permissão", async () => {
  const { f, c } = preparar(),
    linha = salvo();
  linha.draft_graph = desenharFluxo({ ...fluxo, etapas: [...fluxo.etapas, ...fluxo.etapas] });
  f.throwOnError.mockResolvedValue({ data: [linha] });
  await expect(proporEspera(c, "", troca)).rejects.toThrow("Qual espera");
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  await expect(proporEspera(c, "", troca)).rejects.toThrow("permissão");
  expect(f.select).toHaveBeenCalledTimes(1);
  expect(atualizarFluxo).not.toHaveBeenCalled();
});

const funilComercial = { id: randomUUID(), name: "Comercial", updated_at: versao };
const etapaOrcamento = { id: randomUUID(), name: "Orçamento", updated_at: versao };
const regraDaEtapa = {
  recurso: "automacao",
  nome: "Retorno de orçamento",
  evento: "lead.stage_changed",
  etiqueta: null,
  recorte: { funil: "Comercial", etapa: "Orçamento" },
  efeito: { acao: "tarefa", titulo: "Retornar orçamento", vence_em_dias: 1 },
} satisfies Rotina;

it("vincula o agente somente ao funil revisado e interrompe a gravação se ele mudar", async () => {
  const { funis, c } = preparar();
  funis.throwOnError.mockResolvedValue({ data: [funilComercial] });
  const { plano } = await proporRotina(
    org,
    usuario,
    requestId,
    pedido({
      ...vendedor,
      fluxo: null,
      funil: funilComercial.name,
    }),
  );
  const passo = plano?.dados.passos[0];
  if (passo?.tipo !== "rascunho") throw Error("Esperava a revisão do agente");
  expect(passo.destino).toEqual({
    funil: { id: funilComercial.id, nome: funilComercial.name, versao: versao },
    etapa: null,
  });
  expect(funis.eq).toHaveBeenCalledWith("organization_id", org);
  expect(funis.eq).toHaveBeenCalledWith("is_archived", false);
  funis.throwOnError.mockResolvedValue({ data: [{ ...funilComercial, id: randomUUID() }] });
  await expect(avancar(c, plano!.dados, true, "http://localhost")).rejects.toThrow("mudaram");
});

it("reutiliza a etapa pelo ID e avalia os três casos pelo motor", async () => {
  const { funis, etapas } = preparar();
  funis.throwOnError.mockResolvedValue({ data: [funilComercial] });
  etapas.throwOnError.mockResolvedValue({ data: [etapaOrcamento] });
  const { plano } = await proporRotina(org, usuario, requestId, pedido(regraDaEtapa));
  const passo = plano?.dados.passos[0];
  if (passo?.tipo !== "rascunho") throw Error("Esperava uma revisão");
  expect(passo.destino?.etapa?.id).toBe(etapaOrcamento.id);
  expect(etapas.eq).toHaveBeenCalledWith("pipeline_id", funilComercial.id);
  expect(etapas.eq).toHaveBeenCalledWith("organization_id", org);
  expect(requireRole).toHaveBeenCalledWith("manager", { requestId, resource: "pipeline_stages" });
  const regra = montarRegra(regraDaEtapa, null, passo.destino);
  const passa = (pipeline_id: string, to_stage_id: string) =>
    evaluateConditions(regra.conditions, { lead: { pipeline_id }, event: { to_stage_id } });
  expect(passa(funilComercial.id, etapaOrcamento.id)).toBe(true);
  expect(passa(funilComercial.id, randomUUID())).toBe(false);
  expect(passa(randomUUID(), etapaOrcamento.id)).toBe(false);
});
it("recusa funil ambíguo e revalida a etapa antes de gravar", async () => {
  const { funis, etapas, c } = preparar();
  funis.throwOnError
    .mockResolvedValueOnce({ data: [funilComercial, { ...funilComercial, id: randomUUID() }] })
    .mockResolvedValue({ data: [funilComercial] });
  etapas.throwOnError.mockResolvedValue({ data: [etapaOrcamento] });
  expect((await proporRotina(org, usuario, requestId, pedido(regraDaEtapa))).erro).toContain(
    "nome exato do funil",
  );
  expect(etapas.select).not.toHaveBeenCalled();
  const { plano } = await proporRotina(org, usuario, requestId, pedido(regraDaEtapa));
  etapas.throwOnError.mockResolvedValue({ data: [{ ...etapaOrcamento, id: randomUUID() }] });
  await expect(avancar(c, plano!.dados, true, "http://localhost")).rejects.toThrow("mudaram");
  expect(regra).not.toHaveBeenCalled();
});
it("preserva o alcance quando falta a etapa, o filtro ou o acesso", async () => {
  const { funis, etapas } = preparar();
  funis.throwOnError.mockResolvedValue({ data: [funilComercial] });
  expect((await proporRotina(org, usuario, requestId, pedido(regraDaEtapa))).erro).toContain(
    "etapa",
  );
  expect(() =>
    montarRegra({ ...regraDaEtapa, recorte: undefined, evento: "lead.created" }, null),
  ).toThrow();
  vi.mocked(requireRole).mockImplementation(async (_papel, opts) =>
    opts?.resource === "pipeline_stages"
      ? ({ ok: false } as never)
      : ({ ok: true, org: { orgId: org }, user: { id: usuario } } as never),
  );
  etapas.select.mockClear();
  expect((await proporRotina(org, usuario, requestId, pedido(regraDaEtapa))).erro).toContain(
    "permissão",
  );
  expect(etapas.select).not.toHaveBeenCalled();
});

it("resolve as dependências pelos nomes e avalia o filtro pelo motor nativo", () => {
  const p = pedido(gatilho, vendedor, fluxo),
    [f, r, a] = ordenarRotina(org, p);
  expect([f!.conteudo, r!.conteudo, a!.conteudo]).toEqual([fluxo, gatilho, vendedor]);
  expect([a!.fluxo_id, r!.fluxo_id]).toEqual([f!.id, f!.id]);
  expect(ordenarRotina(randomUUID(), p)[0]?.id).not.toBe(f!.id);
  const conf = montarRegra(gatilho, r!.fluxo_id);
  expect(conf.actions).toEqual([
    {
      type: "start_message_flow",
      config: { surface: "followup", flow_pointer_id: f!.id, replace_live_flow: false },
    },
  ]);
  expect(evaluateConditions(conf.conditions, { contact: { tags: ["instalacao"] } })).toBe(true);
  expect(evaluateConditions(conf.conditions, { contact: { tags: ["outra"] } })).toBe(false);
  expect(
    montarRegra(
      { ...gatilho, efeito: { acao: "tarefa", titulo: "Recuperar", vence_em_dias: 2 } },
      null,
    ).actions,
  ).toMatchObject([
    { type: "create_task", config: { atribuir_a: "dono_do_lead", vence_em_dias: 2 } },
  ]);
});
it("rejeita ativação, alvo ausente, programa arbitrário e duplicidade", () => {
  for (const extra of [
    { is_active: true },
    { id: randomUUID() },
    { efeito: { acao: "call_webhook", url: "externo" } },
  ]) {
    expect(
      pedidoDeRotina.safeParse({ objetivo: "Teste", recursos: [{ ...gatilho, ...extra }] }).success,
    ).toBe(false);
  }
  expect(() => ordenarRotina(org, pedido(gatilho))).toThrow("vínculo");
  expect(() =>
    ordenarRotina(org, pedido(fluxo, { ...fluxo, nome: fluxo.nome.toUpperCase() })),
  ).toThrow("repetidos");
});
it("o motor percorre o desenho interno com relógio controlado e sem mensagem", () => {
  const graph = desenharFluxo(fluxo);
  let agora = new Date(versao);
  function passo(i: number, waitElapsed = false) {
    const node = graph.nodes[i]!;
    return processNode({
      node,
      edges: graph.edges,
      clock: () => agora,
      waitElapsed,
      enrollment: {
        id: "e",
        organization_id: org,
        pointer_id: "p",
        version_id: "v",
        contact_id: "c",
        conversation_id: null,
        current_node_id: node.id,
        status: "active",
        next_eval_at: agora.toISOString(),
        claimed_until: null,
        attempts: 0,
        max_attempts: 5,
        last_error: null,
        steps_taken: i,
        outcome: null,
        cancel_reason: null,
        started_at: versao,
        completed_at: null,
        updated_at: versao,
      },
      lead: { lead_stage: null, tags: [], steps_taken: i, last_outcome: null },
    });
  }
  expect(graph.settings?.somente_interno).toBe(true);
  expect(passo(0)).toMatchObject({ kind: "advance", next_node_id: "n1" });
  const depois = new Date(agora.getTime() + 1800000);
  expect(passo(1)).toEqual({ kind: "wait", next_eval_at: depois });
  agora = depois;
  expect(passo(1, true)).toMatchObject({ kind: "advance", next_node_id: "n2" });
  expect(graph.nodes[2]).toMatchObject({
    type: "internal_task",
    config: { titulo: "Conferir instalação", atribuir_a: "dono_do_lead" },
  });
  expect(passo(2)).toMatchObject({ kind: "advance", next_node_id: "n3" });
  expect(passo(3)).toMatchObject({ kind: "complete" });
});

it("só emite o recibo quando a versão gravada tem exatamente as capacidades aprovadas", async () => {
  const conteudo = { ...vendedor, fluxo: null, ferramentas: ["crm_find_free_slots"] };
  const [passo] = ordenarRotina(org, pedido(conteudo));
  const agente = tabela(),
    v = tabela();
  const db = {
    from: (t: string) => (t === "ai_agents" ? agente : v),
  } as unknown as ContextoPlano["db"];
  agente.throwOnError.mockResolvedValue({
    data: {
      name: vendedor.nome,
      kind: "mcp_agent",
      model: "teste/modelo",
      paused_at: versao,
      system_prompt: vendedor.instrucoes,
      updated_at: versao,
    },
  });
  const versaoSalva = {
    status: "draft",
    version_number: 1,
    system_prompt: vendedor.instrucoes,
    provider: "teste",
    model: "modelo",
    followup: { enabled: false, flow_pointer_ids: [], send_window: null },
  };
  for (const tools of [[], ["crm_find_free_slots", "crm_book_appointment"]]) {
    v.throwOnError.mockResolvedValue({ data: { ...versaoSalva, tool_ids: tools } });
    await expect(verificarRascunho({ db, org, usuario, requestId }, passo!)).rejects.toThrow();
  }
  v.throwOnError.mockResolvedValue({ data: { ...versaoSalva, tool_ids: conteudo.ferramentas } });
  await expect(verificarRascunho({ db, org, usuario, requestId }, passo!)).resolves.toEqual({
    id: passo!.id,
    versao,
  });
  const comFunil = {
    ...passo!,
    conteudo: { ...conteudo, funil: funilComercial.name },
    destino: {
      funil: { id: funilComercial.id, nome: funilComercial.name, versao },
      etapa: null,
    },
  };
  for (const ids of [[], [randomUUID()], [funilComercial.id, randomUUID()]]) {
    v.throwOnError.mockResolvedValue({
      data: { ...versaoSalva, tool_ids: conteudo.ferramentas, pipeline_ids: ids },
    });
    await expect(verificarRascunho({ db, org, usuario, requestId }, comFunil)).rejects.toThrow();
  }
  v.throwOnError.mockResolvedValue({
    data: { ...versaoSalva, tool_ids: conteudo.ferramentas, pipeline_ids: [funilComercial.id] },
  });
  await expect(verificarRascunho({ db, org, usuario, requestId }, comFunil)).resolves.toEqual({
    id: passo!.id,
    versao,
  });
});

it("a criação de agente exige admin e a proposta inteira falha antes de gravar", async () => {
  const { a } = preparar();
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  expect(
    (await proporRotina(org, usuario, requestId, pedido({ ...vendedor, fluxo: null }))).erro,
  ).toContain("permissão");
  expect(requireRole).toHaveBeenCalledWith("admin", { requestId, resource: "ai_agents" });
  expect(a.select).not.toHaveBeenCalled();
});
it("resolve vínculos entre partes de um pedido e recusa a proposta inteira para alvos repetidos", async () => {
  preparar();
  const combinado = reunirRascunhosDoPedido([pedido(gatilho), pedido(fluxo)]);
  const revisao = await proporRotina(org, usuario, requestId, combinado);
  const passos = revisao.plano!.dados.passos;
  expect(passos).toMatchObject([
    { tipo: "rascunho", conteudo: fluxo },
    { tipo: "rascunho", conteudo: gatilho, fluxo_id: expect.any(String) },
  ]);
  expect(passos[1]).toMatchObject({ fluxo_id: (passos[0] as { id: string }).id });
  const repetido = reunirRascunhosDoPedido([pedido(gatilho), pedido(fluxo, gatilho)]);
  expect((await proporRotina(org, usuario, requestId, repetido)).erro).toContain("repetidos");
  expect(gravar).not.toHaveBeenCalled();
  expect(regra).not.toHaveBeenCalled();
});

it("reutiliza um rascunho criado na tela, liga pelo ID real e barra mudança posterior", async () => {
  const { f, c } = preparar();
  const linha = salvo();
  f.throwOnError.mockResolvedValue({ data: [linha] });
  const proposta = await proporRotina(org, usuario, requestId, {
    ...pedido(gatilho, vendedor),
    fluxos_existentes: [{ nome: fluxo.nome, ajuste: null }],
  });
  const dados = proposta.plano!.dados;
  expect(dados.passos).toMatchObject([
    { tipo: "usar_fluxo", id: linha.id },
    { fluxo_id: linha.id },
    { fluxo_id: linha.id },
  ]);
  const conferido = await avancar(c, dados, true, "http://localhost");
  expect(conferido.dados.conferidos).toEqual([{ id: linha.id, versao }]);
  f.throwOnError.mockResolvedValue({ data: [{ ...linha, updated_at: "2026-12-02T00:00:00Z" }] });
  await expect(avancar(c, conferido.dados, true, "http://localhost")).rejects.toThrow("mudaram");
  expect(gravar).not.toHaveBeenCalled();
  expect(regra).not.toHaveBeenCalled();
  expect(atualizarFluxo).not.toHaveBeenCalled();
});

it("combina alteração de espera e criação, verificando a versão ao retomar a revisão", async () => {
  const { f, c } = preparar(),
    linha = salvo();
  f.throwOnError.mockResolvedValue({ data: [linha] });
  const proposta = await proporRotina(org, usuario, requestId, {
    ...pedido(gatilho),
    fluxos_existentes: [
      {
        nome: fluxo.nome,
        ajuste: {
          rotulo: null,
          minutos_atuais: 30,
          novos_minutos: 120,
        },
      },
    ],
  });
  const dados = proposta.plano!.dados;
  expect(dados.passos).toMatchObject([
    { tipo: "espera", id: linha.id, antes: 30, depois: 120 },
    { tipo: "rascunho", fluxo_id: linha.id },
  ]);
  expect(await revisarPendentes(c, dados, false)).toEqual(dados.passos);
  f.throwOnError.mockResolvedValue({ data: [{ ...linha, updated_at: "2026-12-02T00:00:00Z" }] });
  await expect(revisarPendentes(c, dados, false, true)).rejects.toThrow("mudaram");
  expect(atualizarFluxo).not.toHaveBeenCalled();
});

it("recusa homônimos, reuso sem vínculo e a perda de acesso ao recurso", async () => {
  const { f } = preparar(),
    linha = salvo();
  const existente = [{ nome: fluxo.nome, ajuste: null }];
  f.throwOnError.mockResolvedValue({ data: [linha, { ...linha, id: randomUUID() }] });
  expect(
    (
      await proporRotina(org, usuario, requestId, {
        ...pedido(gatilho),
        fluxos_existentes: existente,
      })
    ).plano,
  ).toBeUndefined();
  f.throwOnError.mockResolvedValue({ data: [linha] });
  expect(
    (
      await proporRotina(org, usuario, requestId, {
        ...pedido({ ...vendedor, fluxo: null }),
        fluxos_existentes: existente,
      })
    ).plano,
  ).toBeUndefined();
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  expect(
    (
      await proporRotina(org, usuario, requestId, {
        ...pedido(gatilho),
        fluxos_existentes: existente,
      })
    ).erro,
  ).toContain("permissão");
  expect(regra).not.toHaveBeenCalled();
});

it("protege um recurso homônimo e nunca grava ao propor", async () => {
  const { r } = preparar();
  r.throwOnError.mockResolvedValueOnce({ data: [{ id: randomUUID() }] });
  const p = await proporRotina(org, usuario, requestId, pedido(gatilho, fluxo));
  expect(p.erro).toContain("existente");
  expect(gravar).not.toHaveBeenCalled();
  expect(regra).not.toHaveBeenCalled();
});
it("consulta após perda da resposta e barra o vínculo se mudaram o fluxo anterior", async () => {
  const { c, f } = preparar();
  const { plano } = await proporRotina(org, usuario, requestId, pedido(gatilho, fluxo));
  const dados = plano!.dados,
    url = "http://localhost:3011";
  const id = ordenarRotina(org, pedido(fluxo))[0]!.id;
  const salvo = {
    name: fluxo.nome,
    draft_graph: desenharFluxo(fluxo),
    status: "draft",
    active_version_id: null,
    surface: "followup",
    handoff_policy: "pause",
    send_when_assigned: false,
    trigger_config: { kind: "manual", cancel_on_reply: true },
    updated_at: versao,
  };
  vi.mocked(gravar).mockRejectedValueOnce(Error("rede"));
  await expect(avancar(c, dados, true, url)).rejects.toThrow("rede");
  expect(vi.mocked(gravar).mock.calls[0]?.[1]?.revisao).toMatchObject({
    id,
    empresa: org,
    usuario,
    grafo: salvo.draft_graph,
  });
  f.throwOnError.mockResolvedValueOnce({ data: salvo });
  const parcial = await avancar(c, dados, false, url);
  expect(parcial.dados.conferidos).toEqual([{ id, versao }]);
  f.throwOnError.mockResolvedValueOnce({ data: { ...salvo, draft_graph: {} } });
  await expect(avancar(c, parcial.dados, true, url)).rejects.toThrow("mudaram");
  expect(gravar).toHaveBeenCalledTimes(1);
  expect(regra).not.toHaveBeenCalled();
  expect(f.eq).toHaveBeenCalledWith("organization_id", org);
});
it("só confirma uma regra se a releitura preservar o filtro e o estado pausado", async () => {
  const { c, r } = preparar();
  const rotina = {
    ...gatilho,
    efeito: { acao: "etiquetar", etiqueta: "prioridade" },
  } satisfies Rotina;
  const { plano } = await proporRotina(org, usuario, requestId, pedido(rotina));
  const alvo = montarRegra(rotina, null),
    salvo = { ...alvo, is_active: false, updated_at: versao };
  for (const alteracao of [{ is_active: true }, { conditions: [] }]) {
    r.throwOnError.mockResolvedValueOnce({ data: { ...salvo, ...alteracao } });
    await expect(avancar(c, plano!.dados, false, "http://localhost")).rejects.toThrow("mudaram");
  }
  r.throwOnError.mockResolvedValueOnce({ data: salvo });
  const conferido = await avancar(c, plano!.dados, false, "http://localhost");
  expect(conferido.dados.conferidos).toHaveLength(1);
  expect(regra).not.toHaveBeenCalled();
});

it("só ensaia o evento pedido e não executa a ação da regra", async () => {
  const { c, r } = preparar();
  r.throwOnError.mockResolvedValue({
    data: [{ id: randomUUID(), name: "Retorno", is_active: false, trigger_event: "lead.created" }],
  });
  const resposta = await ensaiarRegra(c, "", { regra: "Retorno", evento: "lead.won" });
  expect(resposta.leitura).toMatchObject({ estado: "evento_nao_dispara_a_regra", ativa: false });
  expect(regra).not.toHaveBeenCalled();
});
it("recusa perder a proteção de primeiro contato em uma regra de envio", () => {
  expect(() =>
    montarRegra(
      {
        recurso: "automacao",
        nome: "Convite",
        evento: "contact.phone_added",
        etiqueta: "origem",
        efeito: {
          acao: "primeira_mensagem",
          canal: "Comercial",
          autorizacao: "aceite",
          texto: "Podemos conversar?",
        },
      },
      null,
      undefined,
      { id: randomUUID(), nome: "Comercial" },
    ),
  ).toThrow("primeiro contato");
});
