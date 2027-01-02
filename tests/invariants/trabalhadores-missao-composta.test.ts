import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";
import { db as banco, falar, responder } from "../support/analise-apoio";
import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, decidir } from "../support/propostas-pg";
import { abrirEmpresa, contratar, criar, encerrar, instalar, linhas, pessoa, pool, reivindicarSempre, tarefa as situacaoDa, valor } from "./trabalhadores-apoio";

/**
 * MÓDULO `trabalhadores`: uma missão que atravessa quatro funções, cada uma na própria subtarefa e só com as ferramentas
 * dela, pela rota `/api/mcp`. As pessoas decidem no meio, e quem coordena junta o que voltou.
 */
const ligado = vi.hoisted(() => ({ db: null as unknown, pool: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ligado.db }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ligado.pool }));
vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<typeof Audiencia>()),
  // Usa um filtro que o adaptador não fala. A consulta tem teste próprio.
  contatosQueRecusaramMarketingNaPlataforma: async () => new Set<string>(),
}));

import { POST } from "@/app/api/mcp/route";
import type * as Audiencia from "@/lib/campanhas/consulta-de-audiencia";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { Funcao } from "@/lib/trabalhadores/contratos";
import { FERRAMENTAS_DO_TRABALHADOR } from "@/lib/trabalhadores/ferramentas";
import { avancarEnsaios, type MotorDoEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { aplicarProposta } from "@/lib/trabalhadores/propostas/aplicar";
import { ferramentasDaExecucao } from "@/lib/trabalhadores/perfis";
import { emitirTokenDaExecucao } from "@/lib/trabalhadores/token";

// A hora inteira, como o PostgREST a devolve: a conferência de quem salvou por último compara os microssegundos.
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);
process.env.ANTHROPIC_API_KEY = "chave-ficticia";

const token = pgComoSupabase(pool);
const db = {
  rpc: banco.rpc.bind(banco),
  from: (tabela: string) => {
    if (tabela !== "api_tokens") return banco.from(tabela);
    const t = token.from(tabela);
    return { ...t, select: (c: string, o?: never) => t.select(c?.replace("organizations!inner(status)", "organizations:organization_id(status)"), o) };
  },
} as unknown as ReturnType<typeof createAdminClient>;
ligado.db = db;
ligado.pool = pool;
const paraDecidir = bancoDasOperacoes(pool);

beforeAll(async () => {
  await instalar();
});
afterAll(() => pool.end());

type Saida = Record<string, unknown>;

/** Quem responde e julga pela IA no teste. */
const motor = {
  responder: async () => ({
    ok: true,
    data: {
      run_id: randomUUID(), status: "ok", final_text: "Resposta fictícia", tool_calls: [], guardrails: { passou: true }, stub: false,
      cost_cents: 1, tokens_in: 100, tokens_out: 20,
    },
  }),
  julgar: async () => ({ resultado: "melhor", motivo: "mais_clara", custo_microdolares: 500 }),
} as unknown as MotorDoEnsaio;

/** A próxima execução da fila, com o acesso que o servidor dá às funções de quem a pegou. */
async function atender(org: string, autor: string) {
  const t = await reivindicarSempre();
  const quem = await valor<string>("select trabalhador_id from public.trabalhadores_tarefas where id = $1", [t.tarefa_id]);
  const funcoes = await valor<Funcao[]>("select funcoes from public.trabalhadores_equipe where id = $1", [quem]);
  const { token: chave } = await emitirTokenDaExecucao(db, {
    orgId: org, execucaoId: t.execucao_id, posseId: t.posse_id, autor, papel: t.papel, prazoEm: t.prazo_em, funcoes, autonomia: 4,
    // Do módulo, pede tudo: quem corta é a função. Do CRM, o que o servidor dá a ela.
    ferramentas: [...FERRAMENTAS_DO_TRABALHADOR.map((f) => f.name), ...ferramentasDaExecucao(funcoes, null, null)],
  });
  const pedir = async (method: string, params: Saida) => {
    const res = await POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${chave}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }) as unknown as Parameters<typeof POST>[0],
    );
    const texto = await res.text();
    return (JSON.parse(/^data: (.*)$/m.exec(texto)?.[1] ?? texto) as { result: { content: { text: string }[]; tools: { name: string }[] } }).result;
  };
  return {
    t, funcoes,
    ferramentas: async () => (await pedir("tools/list", {})).tools.map((f) => f.name),
    /** O que a porta responde a uma ferramenta que não é desta função. */
    recusa: async (name: string) => (await pedir("tools/call", { name, arguments: {} })) as unknown,
    async usar(name: string, args: Saida = {}): Promise<Saida> {
      const saida = (await pedir("tools/call", { name, arguments: args })).content[0]!.text;
      try {
        return JSON.parse(saida) as Saida;
      } catch {
        throw new Error(`${name}: ${saida}`);
      }
    },
  };
}

it("a analista acha, a treinadora propõe, o testador ensaia, o operador prepara o lote, e quem coordena junta", async () => {
  const e = await abrirEmpresa();
  await pool.query("update public.user_organizations set role = 'admin' where user_id = $1", [e.autor]);
  const dono = { userId: e.autor, role: "admin" as const };
  const { agente, versao } = await agenteNoAr(e.org, e.autor);
  const cliente = await pessoa(e.org);
  const ontem = Date.now() - 86_400_000;
  const pergunta = await falar(e, cliente, new Date(ontem).toISOString(), { body: "Vocês entregam em casa?" });
  const resposta = await responder(e, cliente, new Date(ontem + 60_000).toISOString(), { body: "Não sei informar." });
  const equipe: Record<string, string> = {};
  for (const funcao of ["coordenador", "analista", "treinador", "testador", "operador"]) {
    equipe[funcao] = await contratar(e.org, { nome: `Pessoa ${funcao}`, funcoes: [funcao] });
  }

  // ── quem coordena divide ──
  const missao = await criar({ ...e, trabalhador: equipe.coordenador! }, { titulo: "Melhorar o atendimento de entrega", tipo: "investigar", modo_de_leitura: "completa" });
  const mae = await atender(e.org, e.autor);
  expect([mae.t.tarefa_id, mae.funcoes]).toEqual([missao, ["coordenador"]]);
  const delegar = async (funcao: string, tipo: string, mais: Saida = {}) =>
    (await mae.usar("trabalho_delegar", { titulo: `Parte: ${funcao}`, pedido: "Cuide das dúvidas de entrega.", tipo, trabalhador_id: equipe[funcao], ...mais })).tarefa_id as string;
  const analise = await delegar("analista", "investigar", { modo_de_leitura: "completa" });
  const correcao = await delegar("treinador", "preparar", { depende_de: [analise], prioridade: "alta" });
  const teste = await delegar("testador", "testar", { depende_de: [analise] });
  const lote = await delegar("operador", "preparar", { depende_de: [correcao, teste] });
  await encerrar(mae.t);
  expect(await Promise.all([missao, analise, correcao, teste, lote].map(situacaoDa))).toEqual([
    expect.stringMatching(/^bloqueada/), "na_fila", expect.stringMatching(/^bloqueada/), expect.stringMatching(/^bloqueada/), expect.stringMatching(/^bloqueada/),
  ]);

  /** Cada parte recebe só o que é da função dela, além do que serve a todas. */
  const DE_TODAS = ["trabalho_ver", "trabalho_comentar", "trabalho_perguntar", "trabalho_guardar_ponto", "trabalho_concluir"];
  const DO_CRM = ["crm_list_pipelines", "crm_list_stages"];
  const pegar = async (esperada: string, dela: string[], deOutra: string[]) => {
    const p = await atender(e.org, e.autor);
    expect(p.t.tarefa_id).toBe(esperada);
    expect((await p.ferramentas()).sort()).toEqual([...DE_TODAS, ...dela].sort());
    for (const nome of deOutra) expect([nome, JSON.stringify(await p.recusa(nome))]).toEqual([nome, expect.stringContaining("ferramenta_nao_permitida")]);
    return p;
  };

  // ── a analista acha, com a mensagem que prova ──
  const analista = await pegar(analise, [
    "trabalho_conversas_proximas", "trabalho_ler_conversa", "trabalho_metrica", "trabalho_entregar_analise", "trabalho_avaliar",
    ...DO_CRM, "crm_count_conversations", "crm_count_leads", "crm_get_pipeline_forecast", "crm_get_queue_status", "crm_list_tags",
  ], ["trabalho_propor", "trabalho_delegar", "crm_search_products"]);
  await analista.usar("trabalho_conversas_proximas");
  await analista.usar("trabalho_ler_conversa", { conversation_id: cliente.conversa });
  expect(await analista.usar("trabalho_entregar_analise", {
    titulo: "Dúvidas de entrega", resumo: "A IA não soube responder sobre entrega.",
    achados: [{
      categoria: "resposta_fora_do_ensinado", titulo: "A IA não sabe da entrega", explicacao: "Quem perguntou ficou sem saber.",
      provas: [pergunta, resposta].map((message_id) => ({ conversation_id: cliente.conversa, message_id })),
    }],
  })).toMatchObject({ achados: 1 });
  await encerrar(analista.t);
  expect(await situacaoDa(analise)).toBe("concluida");

  // ── a treinadora propõe a correção a partir do que a analista entregou ──
  const treinadora = await pegar(correcao, [
    "trabalho_ver_configuracao", "trabalho_prever", "trabalho_propor", "trabalho_ensaiar", "trabalho_ver_ensaio",
    ...DO_CRM, "crm_list_event_types", "crm_list_message_templates", "crm_search_products",
  ], ["trabalho_ler_conversa", "trabalho_buscar_negocios", "crm_count_leads"]);
  const { depende_de } = (await treinadora.usar("trabalho_ver")) as { depende_de: { achados: { id: string }[] }[] };
  expect(depende_de).toMatchObject([{ tarefa_id: analise, achados: [{ categoria: "resposta_fora_do_ensinado" }] }]);
  const achado_id = depende_de[0]!.achados[0]!.id;
  // A prévia de um retorno conta no relógio da empresa, e não grava nada.
  const previa = await treinadora.usar("trabalho_prever", { operacao: "retorno.fluxo", conteudo: { nome: "Contar da entrega", publicar: false, escada: { mensagens: [{ texto: "Oi!" }] } } });
  expect(previa.no_tempo).toMatchObject([{ fuso: "America/Sao_Paulo", inicio: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/), trechos: expect.arrayContaining([expect.objectContaining({ fim: expect.objectContaining({ como: "termina" }) })]) }]);
  expect(await valor("select count(*)::int from public.followup_flow_pointers where organization_id = $1", [e.org])).toBe(0);
  const mudanca = await treinadora.usar("trabalho_propor", {
    operacao: "agente.alterar", titulo: "Ensinar a entrega", justificativa: "A IA não sabia responder.", achado_id,
    conteudo: { agent_id: agente, instrucoes: { anexar_ao_final: "Entregamos em casa na cidade toda." } },
  });
  expect(mudanca).toMatchObject({ criada: true, itens_total: 1 });
  expect(await valor("select achado_id from public.trabalhadores_propostas where id = $1", [mudanca.proposta_id])).toBe(achado_id);
  await encerrar(treinadora.t);
  expect(await situacaoDa(correcao)).toBe("em_revisao");

  // ── o testador compara enquanto a mudança espera a pessoa ──
  const testador = await pegar(teste, ["trabalho_ensaiar", "trabalho_ver_ensaio"], ["trabalho_propor", "trabalho_ver_configuracao", "crm_list_pipelines"]);
  const { ensaio_id, volta_com_o_resultado } = await testador.usar("trabalho_ensaiar", {
    proposta_id: mudanca.proposta_id, casos: [{ pergunta: "Entregam no bairro ao lado?", esperado: "Dizer que sim.", nao_pode_piorar: false }],
  });
  expect(await testador.usar("trabalho_ver_ensaio", { ensaio_id })).toMatchObject({ id: ensaio_id, situacao: "na_fila" });
  await encerrar(testador.t);
  expect(await valor("select tarefa_id from public.trabalhadores_ensaios where id = $1", [ensaio_id])).toBe(correcao);
  expect(await valor("select published_version_id from public.ai_agents where id = $1", [agente])).toBe(versao);
  // Ele para sem concluir e só termina depois de ler: até lá, o lote que depende dele também espera.
  expect(volta_com_o_resultado).toBe(true);
  expect(await situacaoDa(teste)).toBe("acompanhando");
  for (let i = 0; i < 12 && (await avancarEnsaios(paraDecidir, pool, "r", motor)) > 0; i += 1);
  expect(await situacaoDa(teste)).toBe("na_fila");
  const deVolta = await pegar(teste, ["trabalho_ensaiar", "trabalho_ver_ensaio"], ["trabalho_propor", "trabalho_ver_configuracao", "crm_list_pipelines"]);
  expect(await deVolta.usar("trabalho_ver")).toMatchObject({ testes: [{ ensaio_id, situacao: "concluido" }] });
  await deVolta.usar("trabalho_concluir", { titulo: "Teste lido", resumo: "A comparação terminou." });
  await encerrar(deVolta.t);
  expect(await situacaoDa(teste)).toBe("concluida");

  // ── a pessoa aprova; só então o lote é liberado ──
  const aprovar = async (id: string) => {
    await decidir(paraDecidir, e.org, id, dono);
    await aplicarProposta(paraDecidir, pool, { orgId: e.org, propostaId: id, requestId: "r" });
    expect(await linhas("select situacao, motivo from public.trabalhadores_itens where proposta_id = $1", [id])).toEqual([{ situacao: "aplicado", motivo: null }]);
  };
  expect(await situacaoDa(lote)).toMatch(/^bloqueada/);
  await aprovar(mudanca.proposta_id as string);
  await pool.query("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [e.org, mudanca.proposta_id]);
  await pool.query("update public.trabalhadores_avaliacoes set situacao = 'cancelada' where organization_id = $1 and situacao = 'agendada'", [e.org]);
  await pool.query("select public.fn_trabalhadores_assentar($1, $2)", [e.org, correcao]);
  expect(await situacaoDa(correcao)).toBe("concluida");

  // ── o operador prepara o lote ──
  const operador = await pegar(lote, [
    "trabalho_ver_configuracao", "trabalho_prever", "trabalho_propor", "trabalho_buscar_negocios", "trabalho_avaliar",
    ...DO_CRM, "crm_count_leads", "crm_get_pipeline_forecast", "crm_list_event_types", "crm_list_message_templates", "crm_list_tags",
  ], ["trabalho_ensaiar", "trabalho_ler_conversa", "crm_count_conversations"]);
  const { negocios } = await operador.usar("trabalho_buscar_negocios");
  const negocio_ids = (negocios as { negocio_id: string }[]).map((n) => n.negocio_id);
  expect(negocio_ids).toEqual([cliente.negocio]);
  const preparo = await operador.usar("trabalho_propor", {
    operacao: "negocios.tarefa", titulo: "Retomar quem perguntou", justificativa: "Agora a resposta existe.", conteudo: { negocio_ids, titulo: "Contar da entrega" },
  });
  expect(preparo).toMatchObject({ criada: true, itens_total: 1, itens_fora: 0 });
  await encerrar(operador.t);
  expect(await valor("select count(*)::int from public.crm_tasks where organization_id = $1", [e.org])).toBe(0);
  await aprovar(preparo.proposta_id as string);
  await pool.query("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [e.org, preparo.proposta_id]);
  await pool.query("update public.trabalhadores_avaliacoes set situacao = 'cancelada' where organization_id = $1 and situacao = 'agendada'", [e.org]);
  await pool.query("select public.fn_trabalhadores_assentar($1, $2)", [e.org, lote]);
  expect(await valor("select count(*)::int from public.crm_tasks where organization_id = $1 and lead_id = $2", [e.org, cliente.negocio])).toBe(1);

  // ── quem coordena volta uma vez, com tudo, e junta ──
  const volta = await pegar(missao, [
    "trabalho_equipe", "trabalho_delegar", "trabalho_acompanhar",
    ...DO_CRM, "crm_count_conversations", "crm_count_leads", "crm_get_queue_status",
  ], ["trabalho_propor", "trabalho_ler_conversa", "crm_list_tags"]);
  const { tarefas } = (await volta.usar("trabalho_acompanhar")) as unknown as { tarefas: { id: string; situacao: string; entregas: unknown[]; propostas: { id: string; situacao: string }[] }[] };
  expect(tarefas.map((x) => [x.id, x.situacao, x.entregas.length, x.propostas.map((p) => [p.id, p.situacao])])).toEqual([
    [analise, "concluida", 1, []],
    [correcao, "concluida", 1, [[mudanca.proposta_id, "aplicada"]]],
    [teste, "concluida", 1, []],
    [lote, "concluida", 1, [[preparo.proposta_id, "aplicada"]]],
  ]);
  await volta.usar("trabalho_concluir", { titulo: "Entrega resolvida", resumo: "A IA aprendeu a entrega, e quem perguntou vai ser chamado." });
  await encerrar(volta.t);
  expect(await situacaoDa(missao)).toBe("concluida");
  expect(await linhas("select tipo from public.trabalhadores_entregas where tarefa_id = $1", [missao])).toEqual([{ tipo: "texto" }]);
  expect(await valor("select count(*)::int from public.trabalhadores_execucoes where organization_id = $1 and situacao in ('na_fila', 'rodando', 'parando')", [e.org])).toBe(0);
}, 60_000);
