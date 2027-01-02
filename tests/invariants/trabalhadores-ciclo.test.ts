import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { situacaoNaTela } from "@/components/trabalhadores/rotulos";
import { completarItem } from "@/components/trabalhadores/vazios";
import { capacidadesPadraoDoOnboarding } from "@/lib/ai/agents/capacidades-padrao";
import { applyProposal, comTravaDaMelhoria } from "@/lib/ai/apply-proposal";
import type * as ModelosDoPlano from "@/lib/ai/modelos-do-plano/regra";
import { versaoForaDoPlano } from "@/lib/ai/modelos-do-plano/regra";
import { FRASE_DO_MODELO_FORA_DO_PLANO, MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { audit } from "@/lib/audit";
import type * as Audiencia from "@/lib/campanhas/consulta-de-audiencia";
import { createAdminClient } from "@/lib/supabase/admin";
import { anexarMissao } from "@/lib/trabalhadores/missao-da-tarefa";
import type { Tarefa } from "@/lib/tarefas/tipos";
import type * as Agendar from "@/lib/trabalhadores/avaliacao/agendar";
import { agendarAvaliacoes } from "@/lib/trabalhadores/avaliacao/agendar";
import { PLANTAS } from "@/lib/trabalhadores/modelos-plantas";
import { agendaJornada, agendaTipo, negociosTarefa, operacaoMontar } from "@/lib/trabalhadores/operacoes/crm";
import { idDoItem } from "@/lib/trabalhadores/operacoes/crm-comum";
import { funilEtapas } from "@/lib/trabalhadores/operacoes/funil";
import { memoriaAnotar } from "@/lib/trabalhadores/operacoes/memoria";
import { negociosInscrever, negociosMover } from "@/lib/trabalhadores/operacoes/negocios";
import { grafoDoRetorno, retornoFluxo } from "@/lib/trabalhadores/operacoes/retorno";
import type { Operacao } from "@/lib/trabalhadores/operacoes/tipos";
import { retornoNoTempo } from "@/lib/trabalhadores/operacoes/retorno-no-tempo";
import { andarPropostas, aplicarProposta, POSSE, resolverIncertos, reverterProposta } from "@/lib/trabalhadores/propostas/aplicar";
import { impressaoAtual, lerProposta, RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";
import { detalharLinha, listarFila } from "@/lib/trabalhadores/propostas/fila";

import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, agenteNuncaPublicado, decidir, pedir, pessoaDe, propondo, versaoDoAgente } from "../support/propostas-pg";
import { abrirEmpresa, eventos, instalar, linhas, mudar, pessoa, pool, valor, varrer, type Empresa } from "./trabalhadores-apoio";

/** O ciclo inteiro de uma proposta contra o Postgres real: do pedido do trabalhador até desfazer. Só dados fictícios. */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<typeof Audiencia>()),
  // Usa um filtro que o adaptador não fala. A consulta tem teste próprio.
  contatosQueRecusaramMarketingNaPlataforma: async () => new Set<string>(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// A regra em si tem teste próprio; aqui se prova que cada caminho pergunta a ela, e com a versão certa.
vi.mock("@/lib/ai/modelos-do-plano/regra", async (original) => ({ ...(await original<typeof ModelosDoPlano>()), versaoForaDoPlano: vi.fn(async () => false) }));
vi.mock("@/lib/trabalhadores/avaliacao/agendar", async (original) => {
  const real = await original<typeof Agendar>();
  // A função de verdade, com o adaptador que fala as consultas dela.
  const { db } = await import("../support/analise-apoio");
  return { ...real, agendarAvaliacoes: vi.fn((_admin: unknown, org: string, id: string) => real.agendarAvaliacoes(db, org, id)) };
});

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);

const admin = bancoDasOperacoes(pool);
let e: Empresa;
let dono: { userId: string; role: "admin" };
let gerente: { userId: string; role: "manager" };

beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  vi.mocked(audit).mockClear();
  e = await abrirEmpresa();
  dono = (await pessoaDe(e.org, "admin")) as typeof dono;
  gerente = (await pessoaDe(e.org, "manager")) as typeof gerente;
});
afterAll(() => pool.end());

const alvo = (id: string) => ({ orgId: e.org, propostaId: id, requestId: "req-teste" });
const aplicar = (id: string) => aplicarProposta(admin, pool, alvo(id));
const recusa = (p: Promise<unknown>): Promise<RecusaDeProposta> =>
  p.then(
    () => { throw new Error("deveria ter recusado"); },
    (erro: unknown) => {
      if (erro instanceof RecusaDeProposta) return erro;
      throw erro;
    },
  );
const situacao = (id: string) => valor<string>("select situacao from public.trabalhadores_propostas where id = $1", [id]);
const itens = (id: string) =>
  linhas<{ s: string }>("select concat_ws('/', situacao, motivo) as s from public.trabalhadores_itens where proposta_id = $1 order by ordem", [id])
    .then((l) => l.map((i) => i.s));
const publicada = (agente: string) =>
  linhas<{ id: string; system_prompt: string; version_number: number }>(
    "select v.id, v.system_prompt, v.version_number from public.ai_agents a join public.ai_agent_versions v on v.id = a.published_version_id where a.id = $1", [agente],
  ).then((l) => l[0]!);
const anotacoes = () => valor<number>("select count(*)::int from public.org_memory_entries where organization_id = $1 and status = 'active'", [e.org]);
const tarefas = (ids: string[]) => valor<number>("select count(*)::int from public.crm_tasks where lead_id = any($1)", [ids]);

const situacaoDaTarefa = (id: string) => valor<string>("select situacao from public.trabalhadores_tarefas where id = $1", [id]);
const auditadas = () => vi.mocked(audit).mock.calls.map(([a]) => a.action as string).filter((a) => a.startsWith("trabalhadores."));
/** Escreve o que só o tempo escreveria: a trava das linhas gravadas é desligada. */
async function semTrava(sql: string, valores: unknown[]) {
  const db = await pool.connect();
  try {
    await db.query("set session_replication_role = replica");
    await db.query(sql, valores);
  } finally {
    await db.query("set session_replication_role = origin");
    db.release();
  }
}
/** O item ficou em curso por mais de cinco minutos, e a varredura o pôs em dúvida há `minutos`. */
async function emDuvida(id: string, minutos = 11) {
  await pool.query("update public.trabalhadores_itens set aplicando_desde = now() - interval '6 minutes' where proposta_id = $1 and situacao in ('aplicando', 'revertendo')", [id]);
  await varrer();
  await semTrava(
    `update public.trabalhadores_eventos set created_at = now() - make_interval(mins => $2) where tipo = 'item_incerto' and dados ->> 'proposta_id' = $1`,
    [id, minutos],
  );
}

const ANOTACAO = { titulo: "Horário", texto: "A loja fictícia abre às nove." };
const trocarPrompt = (agente: string, texto = "Avise que a entrega leva dois dias.") => ({ agent_id: agente, instrucoes: { anexar_ao_final: texto } });
async function negocios(n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) ids.push((await pessoa(e.org)).negocio);
  return ids;
}
const tarefaNos = async (n: number) => ({ negocio_ids: await negocios(n), titulo: "Ligar para o cliente", responsavel_id: gerente.userId });

describe("agente", () => {
  it("altera só o aprovado, publica com recibo, guarda o rascunho humano e desfaz", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const rascunho = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: rascunho, numero: 2, prompt: "Rascunho de uma pessoa em andamento.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });

    const { id, situacao: nasceu } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    expect(nasceu).toBe("em_revisao");
    const tela = await detalharLinha(admin, pool, e.org, id, dono);
    expect(Object.keys(tela.itens[0]!.depois!)).toEqual(["system_prompt"]);
    expect(tela.itens[0]).toMatchObject({ alvo_rotulo: "Recepção", situacao: "pendente", feito: null });

    await decidir(admin, e.org, id, dono);
    expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 1, pendentes: 0 });
    const nova = await publicada(a.agente);
    expect(nova.system_prompt).toContain("dois dias");
    const [depois] = await linhas<{ status: string; system_prompt: string; version_number: number }>(
      "select status, system_prompt, version_number from public.ai_agent_versions where id = $1", [rascunho],
    );
    expect(depois).toMatchObject({ status: "draft", system_prompt: "Rascunho de uma pessoa em andamento." });
    expect(depois!.version_number).toBeGreaterThan(nova.version_number);
    // Repetir não publica outra vez.
    expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
    expect((await publicada(a.agente)).id).toBe(nova.id);

    // O aviso de que a mudança piorou o resultado fecha quando ela é desfeita.
    const aviso = await valor<string>(
      `insert into public.agent_inbox_items (organization_id, kind, severity, ref_kind, ref_id, title)
       values ($1, 'other', 'warn', 'trabalhadores_proposta', $2, 'Aviso fictício') returning id`, [e.org, id]);
    expect(await reverterProposta(admin, pool, alvo(id), dono)).toMatchObject({ situacao: "revertida" });
    expect(await valor("select status from public.agent_inbox_items where id = $1", [aviso])).toBe("resolved");
    expect((await publicada(a.agente)).system_prompt).toBe("Atenda com educação e tire dúvidas da loja.");
    expect((await recusa(reverterProposta(admin, pool, alvo(id), dono))).codigo).toBe("nada_a_aplicar");
  });

  it("alguém publicou no meio: não passa por cima, mostra a diferença e refaz a proposta", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    await decidir(admin, e.org, id, dono);
    const humana = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: humana, numero: 2, prompt: "Versão que uma pessoa publicou agora.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
    await pool.query("select * from public.fn_publish_ai_agent_version($1, $2, $3, true, null)", [e.org, a.agente, humana]);

    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((r.detalhes!.diferencas as Array<{ codigo: string }>).map((d) => d.codigo)).toContain("versao_publicada");
    expect((await publicada(a.agente)).id).toBe(humana);
    expect(await situacao(id)).toBe("substituida");
    const nova = await detalharLinha(admin, pool, e.org, r.detalhes!.nova_proposta_id as string, dono);
    expect(nova).toMatchObject({ situacao: "em_revisao", substitui_id: id });
    expect(nova.itens[0]!.antes).toEqual({ system_prompt: "Versão que uma pessoa publicou agora." });
  });

  it("a publicação humana entre a conferência e a troca também é percebida", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    const { publicarConferido } = await import("@/lib/ai/agents/publicar-conferido");
    const { versaoCandidata } = await import("@/lib/trabalhadores/operacoes/agente");
    const p = (await lerProposta(admin, e.org, id))!;
    const pedido = { ...versaoCandidata({ orgId: e.org, ator: { userId: dono.userId } }, p, p.itens[0]!), requestId: "r", acao: "ai_agent.published" as const };
    expect(await publicarConferido(pool, admin, { ...pedido, publicadaEsperada: randomUUID() })).toEqual({ ok: false, codigo: "mudou_desde_a_previa" });
    expect(await publicarConferido(pool, admin, { ...pedido, impressaoAprovada: "outra" })).toEqual({ ok: false, codigo: "mudou_desde_a_previa" });
    expect((await publicada(a.agente)).id).toBe(a.versao);
    expect(await publicarConferido(pool, admin, pedido)).toMatchObject({ ok: true, anterior: a.versao });
  });

  it("volta a uma versão anterior sem trocar o número", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const quem = await propondo(e);
    const muda = await pedir(admin, quem, "agente.alterar", trocarPrompt(a.agente));
    await decidir(admin, e.org, muda.id, dono);
    await aplicar(muda.id);
    const volta = await pedir(admin, quem, "agente.reverter", { agent_id: a.agente, versao_id: a.versao });
    await decidir(admin, e.org, volta.id, dono);
    await aplicar(volta.id);
    expect((await publicada(a.agente)).system_prompt).toBe("Atenda com educação e tire dúvidas da loja.");
  });
});

describe("modelo de IA que o plano da empresa não inclui", () => {
  let a: Awaited<ReturnType<typeof agenteNoAr>>;
  let outro: string;
  beforeEach(async () => {
    a = await agenteNoAr(e.org, dono.userId);
    outro = await valor<string>("select model_id from public.ai_models where provider = 'anthropic' and deprecated_at is null and model_id <> $1 order by model_id limit 1", [a.modelo]);
  });
  afterEach(() => void vi.mocked(versaoForaDoPlano).mockImplementation(async () => false));
  const foraDoPlano = (modelo: string) =>
    vi.mocked(versaoForaDoPlano).mockImplementation(async (_db, org, agente, v) => org === e.org && agente === a.agente && v.model === modelo);
  const trocarModelo = () => ({ agent_id: a.agente, configuracoes: { provedor: "anthropic", modelo: outro } });
  const IMPEDIDO = { codigo: MODELO_FORA_DO_PLANO, detalhe: FRASE_DO_MODELO_FORA_DO_PLANO };

  it("trocar para ele, ou voltar a uma versão que o usava, não vira proposta, e a frase é a da tela do agente", async () => {
    const antiga = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: antiga, numero: 2, prompt: "Versão antiga fictícia da loja.", modelo: outro, canal: a.canal, autor: dono.userId, status: "superseded" });
    foraDoPlano(outro);
    const quem = await propondo(e);
    for (const [operacao, conteudo] of [["agente.alterar", trocarModelo()], ["agente.reverter", { agent_id: a.agente, versao_id: antiga }]] as const) {
      const r = await recusa(pedir(admin, quem, operacao, conteudo));
      expect([r.codigo, r.detalhes!.impedimentos]).toEqual(["impedida", [IMPEDIDO]]);
    }
    // Quem continua no modelo incluído segue mudando as instruções.
    expect((await pedir(admin, quem, "agente.alterar", trocarPrompt(a.agente))).situacao).toBe("em_revisao");
  });

  it("saiu do plano depois da aprovação: nada é publicado, na conferência nem na própria publicação", async () => {
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarModelo());
    await decidir(admin, e.org, id, dono);
    foraDoPlano(outro);
    const { publicarConferido } = await import("@/lib/ai/agents/publicar-conferido");
    const { versaoCandidata } = await import("@/lib/trabalhadores/operacoes/agente");
    const p = (await lerProposta(admin, e.org, id))!;
    const pedido = { ...versaoCandidata({ orgId: e.org, ator: { userId: dono.userId } }, p, p.itens[0]!), requestId: "r", acao: "ai_agent.published" as const };
    expect(await publicarConferido(pool, admin, pedido)).toEqual({ ok: false, codigo: MODELO_FORA_DO_PLANO });
    expect(((await recusa(aplicar(id))).detalhes!.diferencas as Array<{ codigo: string }>).map((d) => d.codigo)).toContain(MODELO_FORA_DO_PLANO);
    expect((await publicada(a.agente)).id).toBe(a.versao);
  });

  it("desfazer também não volta a ele, e quem pediu lê o motivo de verdade", async () => {
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarModelo());
    await decidir(admin, e.org, id, dono);
    await aplicar(id);
    const noAr = (await publicada(a.agente)).id;
    foraDoPlano(a.modelo);
    const r = await recusa(reverterProposta(admin, pool, alvo(id), dono));
    expect([r.codigo, r.status, r.frase]).toEqual([MODELO_FORA_DO_PLANO, 422, FRASE_DO_MODELO_FORA_DO_PLANO]);
    expect([(await publicada(a.agente)).id, await situacao(id)]).toEqual([noAr, "aplicada"]);
  });
});

describe("a tarefa da equipe guarda a missão que a criou", () => {
  it("e o vínculo só sai com o módulo ligado, para missão desta empresa que ainda existe", async () => {
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "negocios.tarefa", await tarefaNos(1));
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    const [criada] = await linhas<Tarefa>("select * from public.crm_tasks where organization_id = $1", [e.org]);
    const daEquipe = { id: await valor<string>("insert into public.crm_tasks (organization_id, title) values ($1, 'Feita à mão') returning id", [e.org]) } as Tarefa;
    const sumida = { id: await valor<string>("insert into public.crm_tasks (organization_id, title, source_kind) values ($1, 'Missão apagada', $2) returning id", [e.org, `trabalhador:${randomUUID()}`]) } as Tarefa;
    // Um valor estragado não some com os vínculos das outras.
    const ruim = { id: await valor<string>("insert into public.crm_tasks (organization_id, title, source_kind) values ($1, 'Origem ilegível', 'trabalhador:x') returning id", [e.org]) } as Tarefa;
    const vinculos = async (org = e.org) => (await anexarMissao(admin, org, [criada!, ruim, daEquipe, sumida])).map((t) => t.missao_id ?? null);
    expect(await vinculos()).toEqual([quem.tarefaId, null, null, null]);
    expect(await vinculos((await abrirEmpresa()).org)).toEqual([null, null, null, null]);
    await pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', 'false') where id = $1", [e.org]);
    expect(await vinculos()).toEqual([null, null, null, null]);
  });
});

describe("agente que nunca foi publicado", () => {
  const ORIGINAL = "Atenda com educação e tire dúvidas da loja.";
  let a: Awaited<ReturnType<typeof agenteNuncaPublicado>>;
  beforeEach(async () => {
    a = await agenteNuncaPublicado(e.org, dono.userId);
  });
  /** Todas as versões do agente e o ponteiro: o que prova que nada foi ao ar. */
  const estado = async () => ({
    no_ar: await valor<string | null>("select published_version_id from public.ai_agents where id = $1", [a.agente]),
    versoes: await linhas<Record<string, unknown>>("select id, status, system_prompt from public.ai_agent_versions where agent_id = $1 order by version_number", [a.agente]),
  });
  const soRascunho = (system_prompt: string) => ({ no_ar: null, versoes: [{ id: a.rascunho, status: "draft", system_prompt }] });
  const editar = (coluna: string, novo: unknown) => pool.query(`update public.ai_agent_versions set ${coluna} = $2 where id = $1`, [a.rascunho, novo]);
  const publicar = () => pool.query("select * from public.fn_publish_ai_agent_version($1, $2, $3, true, null)", [e.org, a.agente, a.rascunho]);
  const aprovada = async (conteudo: unknown = trocarPrompt(a.agente)) => {
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", conteudo);
    await decidir(admin, e.org, id, dono);
    return id;
  };

  it("a mudança aprovada fica no rascunho, a prévia diz isso, nada é publicado nem medido, e desfazer devolve o rascunho", async () => {
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    const tela = await detalharLinha(admin, pool, e.org, id, dono);
    expect(tela.efeitos).toEqual([expect.objectContaining({ classe: "so_no_rascunho", descricao: "agente_muda_so_no_rascunho" })]);
    expect(tela.itens[0]).toMatchObject({ acao: "alterar", antes: { system_prompt: ORIGINAL }, depois: { system_prompt: expect.stringContaining("dois dias") } });
    await decidir(admin, e.org, id, dono);
    expect(await estado()).toEqual(soRascunho(ORIGINAL));

    for (let vez = 0; vez < 2; vez += 1) {
      expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
      expect(await estado()).toEqual(soRascunho(expect.stringContaining("dois dias") as never));
    }
    expect(await valor("select count(*)::int from public.trabalhadores_avaliacoes where proposta_id = $1", [id])).toBe(0);
    const acoes = () => vi.mocked(audit).mock.calls.map(([x]) => x.action as string).filter((x) => x.startsWith("ai_agent."));
    expect(acoes()).toEqual(["ai_agent.version_updated"]);
    const recibo = () => valor("select recibo from public.trabalhadores_itens where proposta_id = $1", [id]);
    expect(await recibo()).toMatchObject({ alvo_id: a.agente, detalhe: { rascunho_id: a.rascunho } });

    expect(await reverterProposta(admin, pool, alvo(id), dono)).toMatchObject({ situacao: "revertida" });
    expect(await estado()).toEqual(soRascunho(ORIGINAL));
    expect(acoes()).toEqual(["ai_agent.version_updated", "ai_agent.version_updated"]);
  });

  it("parte do rascunho mais novo e troca só o que a pessoa viu", async () => {
    const novo = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: novo, numero: 2, prompt: "Rascunho mais novo da loja fictícia.", modelo: a.modelo, canal: null, autor: dono.userId, status: "draft" });
    await pool.query("update public.ai_agent_versions set max_steps = 7, multimodal_input = false where id = $1", [novo]);
    const linha = () => valor<Record<string, unknown>>("select to_jsonb(v) from public.ai_agent_versions v where id = $1", [novo]);
    const antes = await linha();
    const id = await aprovada({ agent_id: a.agente, configuracoes: { ver_imagens: false, palavras_para_humano: ["gerente"] } });
    await aplicar(id);
    expect(await linha()).toEqual({ ...antes, image_vision_enabled: false, handoff_keywords: ["gerente"] });
    expect((await estado()).versoes[0]).toMatchObject({ id: a.rascunho, system_prompt: ORIGINAL });
    await reverterProposta(admin, pool, alvo(id), dono);
    expect(await linha()).toEqual(antes);
  });

  it.each([
    ["editou o mesmo texto", () => editar("system_prompt", "Texto que uma pessoa acabou de escrever.")],
    ["editou outro campo", () => editar("max_steps", 9)],
    ["abriu outro rascunho", () => versaoDoAgente({ org: e.org, agente: a.agente, id: randomUUID(), numero: 2, prompt: "Outro rascunho de uma pessoa.", modelo: a.modelo, canal: null, autor: dono.userId, status: "draft" })],
  ])("alguém %s depois da aprovação: não passa por cima e refaz a proposta", async (_nome, mexer) => {
    // Texto inteiro novo: a prévia refeita daria o mesmo resultado, e só a base denuncia a edição.
    const id = await aprovada({ agent_id: a.agente, instrucoes: { novo_prompt: "Texto inteiro novo, escrito pelo trabalhador fictício." } });
    await mexer();
    const humano = await estado();
    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((r.detalhes!.diferencas as Array<{ codigo: string }>).map((d) => d.codigo)).toContain("rascunho");
    expect(await estado()).toEqual(humano);
    expect(await situacao(id)).toBe("substituida");
  });

  it("alguém publicou depois da aprovação: a refeita diz que agora muda o atendimento, e pede outra aprovação", async () => {
    const id = await aprovada();
    await publicar();
    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((await publicada(a.agente)).system_prompt).toBe(ORIGINAL);
    const nova = await detalharLinha(admin, pool, e.org, r.detalhes!.nova_proposta_id as string, dono);
    expect(nova).toMatchObject({ situacao: "em_revisao", efeitos: [{ classe: "muda_atendimento_da_ia", descricao: "agente_passa_a_responder_assim" }] });
  });

  it("a própria gravação recusa quem mexeu entre a conferência e ela, e nunca publica", async () => {
    const id = await aprovada();
    const p = (await lerProposta(admin, e.org, id))!;
    const ctx = { admin, orgId: e.org, ator: { userId: dono.userId }, requestId: "r" };
    const { agenteAlterar } = await import("@/lib/trabalhadores/operacoes/agente");
    const gravar = () => agenteAlterar.aplicar(ctx, p as never, p.itens[0]!).then(() => "gravou", (erro: { details?: { motivo?: string } }) => erro.details?.motivo);
    await editar("max_steps", 9);
    expect(await gravar()).toBe("mudou_desde_a_previa");
    await publicar();
    expect(await gravar()).toBe("mudou_desde_a_previa");
    expect((await publicada(a.agente)).system_prompt).toBe(ORIGINAL);
    // O caminho que publica também não aceita esta proposta.
    const { publicarConferido } = await import("@/lib/ai/agents/publicar-conferido");
    const { versaoCandidata } = await import("@/lib/trabalhadores/operacoes/agente");
    const pedido = { ...versaoCandidata(ctx, p, p.itens[0]!), requestId: "r", acao: "ai_agent.published" as const };
    expect(await publicarConferido(pool, admin, pedido)).toEqual({ ok: false, codigo: "mudou_desde_a_previa" });
  });

  it.each([
    ["editou", async () => void (await editar("max_steps", 9))],
    ["publicou", async () => void (await publicar())],
  ])("alguém %s o rascunho depois de aplicar: desfazer não apaga nem publica nada", async (_nome, mexer) => {
    const id = await aprovada();
    await aplicar(id);
    await mexer();
    const humano = await estado();
    expect((await recusa(reverterProposta(admin, pool, alvo(id), dono))).codigo).toBe("mudou_desde_a_aplicacao");
    expect(await estado()).toEqual(humano);
  });

  it("queda depois de gravar: acha o que entrou; com edição de alguém por cima, diz que não dá para saber", async () => {
    const { agenteAlterar } = await import("@/lib/trabalhadores/operacoes/agente");
    const ctx = { admin, orgId: e.org, ator: { userId: dono.userId }, requestId: "r" };
    const p = (await lerProposta(admin, e.org, await aprovada()))!;
    const item = p.itens[0]!;
    expect([await agenteAlterar.localizar(ctx, p as never, item), await agenteAlterar.noAr!(ctx, p as never, item)]).toEqual([null, "nada"]);
    await agenteAlterar.aplicar(ctx, p as never, item);
    expect(await agenteAlterar.localizar(ctx, p as never, item)).toEqual({ alvo_tipo: "agente", alvo_id: a.agente, versao: 1, detalhe: { rascunho_id: a.rascunho } });
    await editar("max_steps", 9);
    expect([await agenteAlterar.localizar(ctx, p as never, item), await agenteAlterar.noAr!(ctx, p as never, item)]).toEqual([null, "nao_da_para_saber"]);
  });

  it("voltar a uma versão anterior continua pedindo versão publicada; sem rascunho nenhum, alterar também; o de outra empresa não aparece", async () => {
    const impedimentos = async (operacao: string, conteudo: unknown, de = e) =>
      ((await recusa(pedir(admin, await propondo(de), operacao, conteudo))).detalhes!.impedimentos as Array<{ codigo: string }>).map((i) => i.codigo);
    expect(await impedimentos("agente.reverter", { agent_id: a.agente, versao_id: a.rascunho })).toEqual(["agente_sem_versao_publicada"]);
    expect(await impedimentos("agente.alterar", trocarPrompt(a.agente), await abrirEmpresa())).toEqual(["agente_nao_encontrado"]);
    await editar("status", "archived");
    expect(await impedimentos("agente.alterar", trocarPrompt(a.agente))).toEqual(["agente_sem_rascunho"]);
    expect(await impedimentos("agente.reverter", { agent_id: a.agente, versao_id: a.rascunho })).toEqual(["agente_sem_versao_publicada"]);
  });
});

describe("agente novo", () => {
  it("nasce pausado, sem número e sem publicar; repetir não cria outro", async () => {
    const { id } = await pedir(admin, await propondo(e), "agente.criar", { nome: "Pós-venda", instrucoes: "Pergunte se o pedido chegou bem e anote a resposta." });
    await decidir(admin, e.org, id, dono);
    await aplicar(id);
    await aplicar(id);
    expect(await itens(id)).toEqual(["aplicado"]);
    expect(
      await linhas(
        `select a.paused_at is not null as pausado, a.published_version_id, v.status, v.channel_session_id
           from public.ai_agents a join public.ai_agent_versions v on v.agent_id = a.id where a.organization_id = $1 and a.name = 'Pós-venda'`,
        [e.org],
      ),
    ).toEqual([{ pausado: true, published_version_id: null, status: "draft", channel_session_id: null }]);
  });
});

describe("o aprovado é o que se aplica", () => {
  const PLANTIOS: Array<[string, string, string]> = [
    ["texto", "update public.trabalhadores_itens set depois = jsonb_set(depois, '{texto}', '\"Outro texto\"') where proposta_id = $1", "depois"],
    ["alvo", "update public.trabalhadores_itens set alvo_id = gen_random_uuid() where proposta_id = $1", "alvo_id"],
    ["ação", "update public.trabalhadores_itens set acao = 'apagar' where proposta_id = $1", "acao"],
    ["efeito", "update public.trabalhadores_propostas set efeitos = '[]' where id = $1", "todos_os_agentes_passam_a_seguir"],
  ];
  it.each(PLANTIOS)("%s trocado depois da aprovação para tudo e aponta o que mudou", async (_nome, sql, codigo) => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    // Só quem escreve direto no banco consegue: a trava das linhas gravadas é desligada para o plantio.
    const db = await pool.connect();
    await db.query("set session_replication_role = replica");
    await db.query(sql, [id]);
    await db.query("set session_replication_role = origin");
    db.release();
    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((r.detalhes!.diferencas as Array<{ codigo: string }>).map((d) => d.codigo)).toContain(codigo);
    expect(await anotacoes()).toBe(0);
    expect(await situacao(id)).toBe("substituida");
  });

  it("ferramenta acrescentada ao agente depois da aprovação também para", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    await decidir(admin, e.org, id, dono);
    const db = await pool.connect();
    await db.query("set session_replication_role = replica");
    await db.query(`update public.trabalhadores_itens set depois = depois || '{"tool_ids": ["crm_move_lead"]}' where proposta_id = $1`, [id]);
    await db.query("set session_replication_role = origin");
    db.release();
    const r = await recusa(aplicar(id));
    expect(r.detalhes!.diferencas).toEqual([
      { onde: "itens", codigo: "depois", antes: expect.not.objectContaining({ tool_ids: expect.anything() }), depois: expect.objectContaining({ tool_ids: ["crm_move_lead"] }) },
    ]);
    expect((await publicada(a.agente)).id).toBe(a.versao);
  });

  it("decidir com a impressão de outra versão da proposta é recusado", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    expect((await recusa(decidir(admin, e.org, id, gerente, "aprovar", { impressao: "x".repeat(64) }))).codigo).toBe("proposta_mudou");
    expect(await situacao(id)).toBe("em_revisao");
  });

  it("efeito desconhecido não vira proposta", async () => {
    const prever = vi.spyOn(memoriaAnotar, "prever").mockResolvedValueOnce({
      conteudo: ANOTACAO, base: {}, impedimentos: [], reversivel: true, efeitos: [{ classe: "desconhecido", codigo: "x", quantidade: null }],
      itens: [{ alvo_tipo: "anotacao", alvo_id: null, acao: "criar", antes: null, depois: ANOTACAO, efeitos: [], situacao: "pendente", motivo: null }],
    });
    const r = await recusa(pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO));
    prever.mockRestore();
    expect(r.codigo).toBe("efeito_desconhecido");
    expect(await valor("select count(*)::int from public.trabalhadores_propostas where organization_id = $1", [e.org])).toBe(0);
  });
});

describe("quem decide", () => {
  it("cada operação pede o seu papel, e rebaixar quem aprovou para a aplicação", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", trocarPrompt(a.agente));
    expect(await detalharLinha(admin, pool, e.org, id, gerente)).toMatchObject({ papel_para_aprovar: "admin", posso_decidir: false });
    expect((await recusa(decidir(admin, e.org, id, gerente))).codigo).toBe("papel_insuficiente");
    expect((await recusa(decidir(admin, e.org, id, gerente, "rejeitar"))).codigo).toBe("papel_insuficiente");
    await decidir(admin, e.org, id, dono);
    await pool.query("update public.user_organizations set role = 'manager' where organization_id = $1 and user_id = $2", [e.org, dono.userId]);
    expect((await recusa(aplicar(id))).codigo).toBe("aprovador_sem_acesso");
    expect((await publicada(a.agente)).id).toBe(a.versao);
    expect(await situacao(id)).toBe("substituida");
  });

  it("proposta de outra empresa não existe daqui", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    const b = await abrirEmpresa();
    const dela = await pessoaDe(b.org, "admin");
    expect((await recusa(detalharLinha(admin, pool, b.org, id, dela))).codigo).toBe("proposta_inexistente");
    expect((await recusa(decidir(admin, b.org, id, dela, "aprovar", { impressao: "x".repeat(64) }))).codigo).toBe("proposta_inexistente");
    expect((await listarFila(pool, b.org, dela, { filtro: "todas", limite: 10 })).data).toEqual([]);
  });

  it("pedir ajuste liga a próxima versão à anterior", async () => {
    const quem = await propondo(e);
    const primeira = await pedir(admin, quem, "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, primeira.id, gerente, "pedir_ajuste", { comentario: "Diga também o sábado." });
    const segunda = await pedir(admin, quem, "memoria.anotar", { ...ANOTACAO, texto: "A loja fictícia abre às nove, inclusive sábado." });
    expect(await detalharLinha(admin, pool, e.org, primeira.id, gerente)).toMatchObject({ situacao: "substituida", substituida_por: segunda.id });
  });

  it("quem só observa não propõe; operação fora da função não passa", async () => {
    const quem = await propondo(e);
    expect((await recusa(pedir(admin, { ...quem, autonomia: 1 }, "memoria.anotar", ANOTACAO))).codigo).toBe("autonomia_insuficiente");
    expect((await recusa(pedir(admin, { ...quem, funcoes: ["analista"] }, "memoria.anotar", ANOTACAO))).codigo).toBe("operacao_fora_da_funcao");
    expect((await recusa(pedir(admin, quem, "nao.existe", {}))).codigo).toBe("operacao_fora_da_funcao");
  });
});

describe("aplicar", () => {
  it("dois ao mesmo tempo não repetem nem recusam item", async () => {
    const c = await tarefaNos(6);
    const { id } = await pedir(admin, await propondo(e), "negocios.tarefa", c);
    await decidir(admin, e.org, id, gerente);
    // Com um item de outra chamada em curso, quem chega só vê o andamento.
    const real = negociosTarefa.aplicar;
    const lento = vi.spyOn(negociosTarefa, "aplicar").mockImplementationOnce(async (...args) => {
      expect(await aplicar(id)).toMatchObject({ situacao: "aplicando", aplicados: 0, pendentes: 6 });
      return real(...args);
    });
    await Promise.all([aplicar(id), aplicar(id), aplicar(id)]);
    expect(lento).toHaveBeenCalledTimes(6);
    lento.mockRestore();
    expect(auditadas().filter((x) => x === "trabalhadores.proposal_applied")).toHaveLength(1);
    expect(await itens(id)).toEqual(Array(6).fill("aplicado"));
    expect(await tarefas(c.negocio_ids)).toBe(6);
    expect(await situacao(id)).toBe("aplicada");
  });

  it("item excluído pela pessoa fica de fora", async () => {
    const c = await tarefaNos(3);
    const { id } = await pedir(admin, await propondo(e), "negocios.tarefa", c);
    const tela = await detalharLinha(admin, pool, e.org, id, gerente);
    await decidir(admin, e.org, id, gerente, "aprovar", { excluidos: [tela.itens[1]!.id] });
    await aplicar(id);
    expect(await itens(id)).toEqual(["aplicado", "excluido", "aplicado"]);
    expect(await tarefas(c.negocio_ids)).toBe(2);
  });

  it("quem a pessoa deixou de fora não volta na proposta refeita, nem na refeita dela", async () => {
    const [fora, um, dois, tres] = (await negocios(4)) as [string, string, string, string];
    const { id } = await pedir(admin, await propondo(e), "negocios.tarefa", { negocio_ids: [fora, um, dois, tres], titulo: "Ligar para o cliente", responsavel_id: gerente.userId });
    const item = (await detalharLinha(admin, pool, e.org, id, gerente)).itens[0]!;
    await decidir(admin, e.org, id, gerente, "aprovar", { excluidos: [item.id] });
    const refeita = async (proposta: string) => {
      // Quem aprovou perdeu o acesso: outra proposta espera a decisão.
      await pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [e.org, gerente.userId]);
      const nova = String((await recusa(aplicar(proposta))).detalhes?.nova_proposta_id);
      const tela = await detalharLinha(admin, pool, e.org, nova, dono);
      expect(tela.itens.map((i) => [i.alvo_id, i.situacao])).toEqual([[fora, "excluido"], [um, "pendente"], [dois, "pendente"], [tres, "pendente"]]);
      expect(tela.efeitos).toMatchObject([{ descricao: "tarefa_para_a_equipe", quantidade: 3 }]);
      await pool.query("update public.user_organizations set role = 'manager' where organization_id = $1 and user_id = $2", [e.org, gerente.userId]);
      return nova;
    };
    const segunda = await refeita(id);
    await decidir(admin, e.org, segunda, gerente);
    const terceira = await refeita(segunda);
    await decidir(admin, e.org, terceira, dono);
    expect(await aplicar(terceira)).toMatchObject({ situacao: "aplicada", aplicados: 3 });
    expect([await tarefas([fora]), await tarefas([um, dois, tres])]).toEqual([0, 3]);
  });

  /** Reivindica o item e some, com ou sem o efeito feito. */
  async function cair(id: string, fez: boolean, minutos?: number) {
    await valor("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, id]);
    const p = (await lerProposta(admin, e.org, id))!;
    if (fez) await memoriaAnotar.aplicar({ admin, orgId: e.org, ator: { userId: gerente.userId }, requestId: "r" }, p as never, p.itens[0]!);
    await emDuvida(id, minutos);
    expect(await itens(id)).toEqual(["incerto/sem_confirmacao"]);
  }

  it("queda depois do efeito: o recibo é achado, e nada se repete", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await cair(id, true);
    // Aplicar de novo não tenta o item em dúvida.
    await aplicar(id);
    expect(await itens(id)).toEqual(["incerto/sem_confirmacao"]);
    // Em dúvida não se mede; confirmado, a medição entra.
    const medicoes = () => valor("select count(*)::int from public.trabalhadores_avaliacoes where proposta_id = $1", [id]);
    expect(await medicoes()).toBe(0);
    await resolverIncertos(admin, pool, "r");
    expect(await itens(id)).toEqual(["aplicado"]);
    expect(await medicoes()).toBe(1);
    expect(await anotacoes()).toBe(1);
    expect(await situacao(id)).toBe("aplicada");
  });

  it("queda antes do efeito: fica dito que não aconteceu, sem tentar outra vez", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await cair(id, false);
    await andarPropostas(admin, pool, "r");
    expect(await itens(id)).toEqual(["recusado/nao_aconteceu"]);
    expect(await anotacoes()).toBe(0);
  });

  it("operação que passa dos cinco minutos e termina depois não é dada como não acontecida", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    const real = memoriaAnotar.aplicar;
    let terminar = () => {};
    const demora = new Promise<void>((ok) => { terminar = ok; });
    let comecou = () => {};
    const emCurso = new Promise<void>((ok) => { comecou = ok; });
    const lenta = vi.spyOn(memoriaAnotar, "aplicar").mockImplementation(async (...args) => {
      comecou();
      await demora;
      return real(...args);
    });
    const sinalDeSempre = POSSE.sinalMs;
    POSSE.sinalMs = 50;
    const aplicando = aplicar(id);
    await emCurso;
    await emDuvida(id);
    await new Promise((ok) => setTimeout(ok, 300));
    // Muito depois do prazo, mas quem aplica ainda está lá: ninguém responde por ela, nem começa a desfazer.
    expect(await resolverIncertos(admin, pool, "r")).toBe(0);
    expect(await itens(id)).toEqual(["incerto/sem_confirmacao"]);
    expect(await reverterProposta(admin, pool, alvo(id), gerente)).toMatchObject({ incertos: 1 });
    // Com o sinal em dia, a varredura não põe em dúvida quem está trabalhando.
    await pool.query("update public.trabalhadores_itens set situacao = 'aplicando' where proposta_id = $1", [id]);
    await new Promise((ok) => setTimeout(ok, 300));
    await varrer();
    expect(await itens(id)).toEqual(["aplicando/sem_confirmacao"]);
    terminar();
    await aplicando;
    POSSE.sinalMs = sinalDeSempre;
    lenta.mockRestore();
    expect(await itens(id)).toEqual(["aplicado"]);
    expect(await anotacoes()).toBe(1);
  });

  it("conferência que não chegou a uma resposta devolve o item, e a volta seguinte aplica", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    const caiu = vi.spyOn(memoriaAnotar, "prever").mockRejectedValueOnce(new Error("conexão perdida"));
    await expect(aplicar(id)).rejects.toThrow("conexão perdida");
    caiu.mockRestore();
    expect([await itens(id), await situacao(id)]).toEqual([["pendente"], "aprovada"]);
    expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
  });

  it("pedidos para desfazer juntos desfazem uma vez", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    const desfazer = vi.spyOn(memoriaAnotar, "reverter");
    await Promise.allSettled([1, 2, 3].map(() => reverterProposta(admin, pool, alvo(id), gerente)));
    expect(desfazer).toHaveBeenCalledTimes(1);
    desfazer.mockRestore();
    expect(await itens(id)).toEqual(["revertido"]);
  });

  it("sem ninguém aplicando, a dúvida recente espera; o efeito achado vale na hora", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await cair(id, false, 1);
    expect(await resolverIncertos(admin, pool, "r")).toBe(0);
    expect(await itens(id)).toEqual(["incerto/sem_confirmacao"]);
    const p = (await lerProposta(admin, e.org, id))!;
    await memoriaAnotar.aplicar({ admin, orgId: e.org, ator: { userId: gerente.userId }, requestId: "r" }, p as never, p.itens[0]!);
    expect(await resolverIncertos(admin, pool, "r")).toBe(1);
    expect(await itens(id)).toEqual(["aplicado"]);
  });

  it("lote de 10: 2 responderam e 1 foi assumido depois da prévia; queda no meio não repete nem perde ninguém", async () => {
    const gente = [];
    for (let i = 0; i < 10; i += 1) gente.push(await pessoa(e.org));
    const ids = gente.map((g) => g.negocio);
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "negocios.tarefa", { negocio_ids: ids, titulo: "Ligar para o cliente", responsavel_id: gerente.userId });
    await decidir(admin, e.org, id, gerente);
    await pool.query("update public.conversations set last_inbound_at = now() where id = any($1)", [[gente[1]!.conversa, gente[4]!.conversa]]);
    await pool.query("update public.conversations set assigned_to_user_id = $2, assignee_kind = 'user', assigned_at = now() where id = $1", [gente[7]!.conversa, gerente.userId]);

    // Na quarta tarefa o efeito entra, e o processo cai antes de saber.
    const real = negociosTarefa.aplicar;
    let n = 0;
    const cai = vi.spyOn(negociosTarefa, "aplicar").mockImplementation(async (...args) => {
      const recibo = await real(...args);
      if ((n += 1) === 4) throw new Error("conexão perdida");
      return recibo;
    });
    const cego = vi.spyOn(negociosTarefa, "localizar").mockImplementation(async () => {
      if (n === 4) throw new Error("conexão perdida");
      return null;
    });
    expect(await aplicar(id)).toMatchObject({ situacao: "aplicando", aplicados: 3 });
    cai.mockRestore();
    cego.mockRestore();
    expect(await tarefas(ids)).toBe(4);

    await aplicar(id);
    await emDuvida(id);
    await resolverIncertos(admin, pool, "r");
    await aplicar(id);
    await andarPropostas(admin, pool, "r");
    const fim = await itens(id);
    expect(fim.map((i, ordem) => (i === "aplicado" ? null : `${ordem}:${i}`)).filter(Boolean)).toEqual(["1:pulado/respondeu", "4:pulado/respondeu", "7:pulado/assumido_por_pessoa"]);
    expect(fim.filter((i) => i === "aplicado")).toHaveLength(7);
    expect(await linhas("select lead_id, count(*)::int as n from public.crm_tasks where lead_id = any($1) group by 1 having count(*) > 1", [ids])).toEqual([]);
    expect(await tarefas(ids)).toBe(7);
  });

  it("as medições entram antes de a tarefa concluir, e a que não tem o que medir conclui", async () => {
    const quem = await propondo(e);
    const mede = await pedir(admin, quem, "negocios.tarefa", await tarefaNos(2));
    await decidir(admin, e.org, mede.id, gerente);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where id = $1", [quem.execucaoId]);
    await aplicar(mede.id);
    await aplicar(mede.id);
    expect(await linhas("select indicador from public.trabalhadores_avaliacoes where proposta_id = $1", [mede.id])).toHaveLength(2);
    expect(await situacaoDaTarefa(quem.tarefaId)).toBe("acompanhando");
    expect(await eventos(quem.tarefaId)).not.toContain("tarefa_encerrada");
    expect(auditadas()).toEqual(["trabalhadores.proposal_decided", "trabalhadores.proposal_applied"]);

    const outro = await propondo(e);
    const semMedida = await pedir(admin, outro, "agente.criar", { nome: "Pós-venda", instrucoes: "Pergunte se o pedido chegou bem e anote a resposta." });
    await decidir(admin, e.org, semMedida.id, dono);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where id = $1", [outro.execucaoId]);
    await aplicar(semMedida.id);
    expect(await situacaoDaTarefa(outro.tarefaId)).toBe("concluida");
  });

  it("falha ao agendar a medição não desfaz a mudança nem prende a tarefa", async () => {
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "negocios.tarefa", await tarefaNos(1));
    await decidir(admin, e.org, id, gerente);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where id = $1", [quem.execucaoId]);
    vi.mocked(agendarAvaliacoes).mockRejectedValueOnce(new Error("fora do ar"));
    expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
    expect(await situacaoDaTarefa(quem.tarefaId)).toBe("concluida");
  });

  it("tarefa pausada pela pessoa continua pausada quando o lote termina", async () => {
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "negocios.tarefa", await tarefaNos(1));
    await decidir(admin, e.org, id, gerente);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where id = $1", [quem.execucaoId]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'pausada' where id = $1", [quem.tarefaId]);
    await aplicar(id);
    expect(await situacao(id)).toBe("aplicada");
    expect(await situacaoDaTarefa(quem.tarefaId)).toBe("pausada");
  });

  it("erro sem resposta certa deixa o item em dúvida, nunca recusado nem repetido", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    const caiu = vi.spyOn(memoriaAnotar, "aplicar").mockRejectedValue(new Error("conexão perdida"));
    expect(await aplicar(id)).toMatchObject({ pendentes: 1, aplicados: 0 });
    await aplicar(id);
    expect(caiu).toHaveBeenCalledTimes(1);
    caiu.mockRestore();
    expect(await itens(id)).toEqual(["aplicando"]);
  });

  it("o relógio aplica o que a pessoa aprovou e registra cada passo", async () => {
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "memoria.anotar", ANOTACAO);
    await andarPropostas(admin, pool, "r");
    expect(await anotacoes()).toBe(0);
    await decidir(admin, e.org, id, gerente);
    await andarPropostas(admin, pool, "r");
    expect(await anotacoes()).toBe(1);
    expect(await eventos(quem.tarefaId)).toEqual(expect.arrayContaining(["proposta_criada", "proposta_decidida", "item_aplicado"]));
  });

  it("rejeitada e à espera não se aplicam", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    expect((await recusa(aplicar(id))).codigo).toBe("proposta_nao_aprovada");
    await decidir(admin, e.org, id, gerente, "rejeitar");
    expect((await recusa(aplicar(id))).codigo).toBe("proposta_nao_aprovada");
    expect(await anotacoes()).toBe(0);
  });

  it.each([[true, "revertido", 0], [false, "aplicado", 1]])("queda ao desfazer (desfez: %s): só o que aconteceu fica registrado", async (fez, fim, sobram) => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    const real = memoriaAnotar.reverter!;
    const caiu = vi.spyOn(memoriaAnotar, "reverter").mockImplementation(async (...args) => {
      if (fez) await real(...args);
      throw new Error("conexão perdida");
    });
    await reverterProposta(admin, pool, alvo(id), gerente);
    caiu.mockRestore();
    expect(await itens(id)).toEqual(["revertendo"]);
    await emDuvida(id);
    await resolverIncertos(admin, pool, "r");
    expect(await itens(id)).toEqual([fim]);
    expect(await anotacoes()).toBe(sobram);
  });

  it("desfazer não apaga o que alguém editou depois", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    await pool.query("update public.org_memory_entries set body = 'Texto corrigido por uma pessoa.' where organization_id = $1", [e.org]);
    expect((await recusa(reverterProposta(admin, pool, alvo(id), gerente))).codigo).toBe("mudou_desde_a_aplicacao");
    expect(await anotacoes()).toBe(1);
    expect(await situacao(id)).toBe("aplicada");
  });
});

describe("desfazer uma sequência com rascunho", () => {
  const mensagem = (texto: string) => ({ nome: "Retomar", escada: { mensagens: [{ texto }] } });
  const ponteiro = (id: string) =>
    linhas<{ name: string; status: string; versao: string; rascunho: string }>(
      "select name, status, active_version_id as versao, draft_graph::text as rascunho from public.followup_flow_pointers where id = $1", [id],
    ).then((l) => l[0]!);
  async function trocada() {
    const quem = await propondo(e);
    const nova = await pedir(admin, quem, "retorno.fluxo", mensagem("Texto de hoje"));
    await decidir(admin, e.org, nova.id, gerente);
    await aplicar(nova.id);
    const fluxo = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const antes = await ponteiro(fluxo);
    const troca = await pedir(admin, quem, "retorno.fluxo", { fluxo_id: fluxo, ...mensagem("Texto proposto"), nome: "Retomar melhor" });
    await decidir(admin, e.org, troca.id, gerente);
    await aplicar(troca.id);
    expect((await ponteiro(fluxo)).rascunho).toContain("Texto proposto");
    return { id: troca.id, fluxo, antes };
  }
  /** Espera até outra conexão estar parada NESTA: uma trava qualquer do banco não conta. */
  const alguemEspera = async (editor: pg.PoolClient) => {
    const { pid } = (await editor.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!;
    await vi.waitFor(
      async () => expect(await valor<number>("select count(*)::int from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))", [pid])).toBeGreaterThan(0),
      { timeout: 10_000 },
    );
  };
  const SALVAR = "update public.followup_flow_pointers set draft_graph = replace(draft_graph::text, 'Texto proposto', 'Rascunho da equipe')::jsonb, updated_at = clock_timestamp() where id = $1";

  it("sem edição depois, volta tudo; com edição, volta o resto e o rascunho da equipe fica", async () => {
    const parada = await trocada();
    await reverterProposta(admin, pool, alvo(parada.id), gerente);
    expect(await ponteiro(parada.fluxo)).toEqual(parada.antes);

    e = await abrirEmpresa();
    gerente = (await pessoaDe(e.org, "manager")) as typeof gerente;
    const editada = await trocada();
    await pool.query(SALVAR, [editada.fluxo]);
    expect(await reverterProposta(admin, pool, alvo(editada.id), gerente)).toMatchObject({ situacao: "revertida" });
    const { rascunho, ...resto } = await ponteiro(editada.fluxo);
    expect(rascunho).toContain("Rascunho da equipe");
    const { rascunho: _rascunho, ...antes } = editada.antes;
    expect(resto).toEqual(antes);
  });

  it("o rascunho salvo entre a leitura e a gravação também fica", async () => {
    const c = await trocada();
    const editor = await pool.connect();
    try {
      await editor.query("begin");
      await editor.query(SALVAR, [c.fluxo]);
      const desfazendo = recusa(reverterProposta(admin, pool, alvo(c.id), gerente));
      await alguemEspera(editor);
      await editor.query("commit");
      expect((await desfazendo).codigo).toBe("mudou_desde_a_aplicacao");
    } finally {
      await editor.query("rollback");
      editor.release();
    }
    expect((await ponteiro(c.fluxo)).rascunho).toContain("Rascunho da equipe");
  });

  it("o tipo de agendamento salvo na tela durante a gravação fica, e a proposta diz por quê", async () => {
    const tipo = await valor<string>("insert into public.calendar_event_types (organization_id, name, slug, duration_minutes) values ($1, 'Visita fictícia', $2, 30) returning id", [e.org, randomUUID()]);
    const noMeio = async <T,>(minutos: number, fazer: () => Promise<T>) => {
      const editor = await pool.connect();
      try {
        await editor.query("begin");
        await editor.query("update public.calendar_event_types set duration_minutes = $2 where id = $1", [tipo, minutos]);
        const fazendo = fazer();
        await alguemEspera(editor);
        await editor.query("commit");
        return await fazendo;
      } finally {
        await editor.query("rollback");
        editor.release();
      }
    };
    const aprovada = async () => {
      const { id } = await pedir(admin, await propondo(e), "agenda.tipo", { tipo_id: tipo, alterar: { duration_minutes: 45 } });
      await decidir(admin, e.org, id, gerente);
      return id;
    };
    const fim = async (id: string) => {
      const item = (await lerProposta(admin, e.org, id))!.itens[0]!;
      return [item.situacao, item.motivo, await valor<number>("select duration_minutes from public.calendar_event_types where id = $1", [tipo])];
    };

    const recusada = await aprovada();
    await noMeio(60, () => aplicarProposta(admin, pool, alvo(recusada)));
    expect(await fim(recusada)).toEqual(["recusado", "mudou_desde_a_previa", 60]);

    const aplicada = await aprovada();
    await aplicarProposta(admin, pool, alvo(aplicada));
    expect((await noMeio(90, () => recusa(reverterProposta(admin, pool, alvo(aplicada), gerente)))).codigo).toBe("mudou_desde_a_aplicacao");
    expect(await fim(aplicada)).toEqual(["aplicado", "mudou_desde_a_aplicacao", 90]);
  });
});

describe("a queda no meio termina num estado inteiro", () => {
  const PUBLICAR = "fn_publish_followup_flow_version";
  const texto = (t: string) => ({ escada: { mensagens: [{ texto: t }] }, gatilho: { kind: "stage_change", params: { stage_id: "" } } });
  const etapaDaEmpresa = (slug: string) =>
    valor<string>("select s.id from public.crm_stages s join public.crm_pipelines f on f.id = s.pipeline_id where f.organization_id = $1 and s.slug = $2 limit 1", [e.org, slug]);
  const fluxos = () =>
    linhas<{ nome: string; situacao: string; rascunho: string; no_ar: string | null }>(
      `select p.name as nome, p.status as situacao, p.draft_graph::text as rascunho, v.graph::text as no_ar
         from public.followup_flow_pointers p left join public.followup_flow_versions v on v.id = p.active_version_id where p.organization_id = $1`, [e.org],
    );
  const comEtapa = async (t: string, slug: string) => {
    const c = texto(t);
    c.gatilho.params.stage_id = await etapaDaEmpresa(slug);
    return c;
  };
  /** O banco recusa a segunda escrita, como quem cai entre as duas. */
  async function semPublicar<T>(fazer: () => Promise<T>): Promise<T> {
    const definicao = await valor<string>("select pg_get_functiondef(p.oid) from pg_proc p where p.proname = $1", [PUBLICAR]);
    await pool.query(
      `create or replace function public.${PUBLICAR}(p_org uuid, p_pointer uuid, p_graph jsonb, p_created_by uuid) returns uuid
       language plpgsql security definer set search_path = public, pg_temp as $f$ begin raise exception 'conexão perdida'; end $f$`,
    );
    try {
      return await fazer();
    } finally {
      await pool.query(definicao);
    }
  }

  it("sequência nova e alterada: sem publicar, nada foi gravado, e a tela diz que não entrou", async () => {
    const quem = await propondo(e);
    const nova = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", ...(await comEtapa("Texto de hoje", "enviado")) });
    await decidir(admin, e.org, nova.id, gerente);
    await semPublicar(() => aplicar(nova.id));
    expect(await fluxos()).toEqual([]);
    await emDuvida(nova.id);
    await resolverIncertos(admin, pool, "r");
    expect(await itens(nova.id)).toEqual(["recusado/nao_aconteceu"]);

    const outra = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", ...(await comEtapa("Texto de hoje", "enviado")) });
    await decidir(admin, e.org, outra.id, gerente);
    await aplicar(outra.id);
    const antes = await fluxos();
    const fluxo_id = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const troca = await pedir(admin, quem, "retorno.fluxo", { fluxo_id, nome: "Retomar melhor", ...(await comEtapa("Texto proposto", "aguardando_pagamento")) });
    await decidir(admin, e.org, troca.id, gerente);
    await semPublicar(() => aplicar(troca.id));
    expect(await fluxos()).toEqual(antes);
  });

  it("desfazer uma sequência é uma escrita só", async () => {
    const quem = await propondo(e);
    const nova = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", ...(await comEtapa("Texto de hoje", "enviado")) });
    await decidir(admin, e.org, nova.id, gerente);
    await aplicar(nova.id);
    const [antes] = await fluxos();
    const fluxo_id = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const troca = await pedir(admin, quem, "retorno.fluxo", { fluxo_id, nome: "Retomar melhor", ...(await comEtapa("Texto proposto", "aguardando_pagamento")) });
    await decidir(admin, e.org, troca.id, gerente);
    await aplicar(troca.id);
    await pool.query("create table public.escritas_no_fluxo (nome text, no_ar uuid)");
    await pool.query(`create function public.fn_conta_escritas() returns trigger language plpgsql as $f$ begin insert into public.escritas_no_fluxo values (new.name, new.active_version_id); return new; end $f$`);
    await pool.query("create trigger conta_escritas after update on public.followup_flow_pointers for each row execute function public.fn_conta_escritas()");
    try {
      await reverterProposta(admin, pool, alvo(troca.id), gerente);
      expect(await valor<number>("select count(*)::int from public.escritas_no_fluxo")).toBe(1);
    } finally {
      await pool.query("drop trigger conta_escritas on public.followup_flow_pointers");
      await pool.query("drop function public.fn_conta_escritas()");
      await pool.query("drop table public.escritas_no_fluxo");
    }
    expect((await fluxos())[0]).toEqual(antes);
  });

  it("o rascunho que a equipe salva entre a conferência e a escrita fica, e a proposta diz que mudou", async () => {
    const quem = await propondo(e);
    const nova = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", ...(await comEtapa("Texto de hoje", "enviado")) });
    await decidir(admin, e.org, nova.id, gerente);
    await aplicar(nova.id);
    const fluxo_id = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const troca = await pedir(admin, quem, "retorno.fluxo", { fluxo_id, nome: "Retomar", ...(await comEtapa("Texto proposto", "enviado")) });
    await decidir(admin, e.org, troca.id, gerente);
    const real = retornoFluxo.aplicar;
    const salvou = vi.spyOn(retornoFluxo, "aplicar").mockImplementationOnce(async (...args) => {
      await pool.query("update public.followup_flow_pointers set draft_graph = replace(draft_graph::text, 'Texto de hoje', 'Rascunho da equipe')::jsonb, updated_at = clock_timestamp() where id = $1", [fluxo_id]);
      return real(...args);
    });
    await aplicar(troca.id);
    salvou.mockRestore();
    expect(await itens(troca.id)).toEqual(["recusado/mudou_desde_a_previa"]);
    const [agora] = await fluxos();
    expect(agora!.rascunho).toContain("Rascunho da equipe");
    expect(agora!.no_ar).toContain("Texto de hoje");
  });

  it("funil sem etapas e etapa sem o ajuste são completados na resolução da dúvida", async () => {
    const quem = await propondo(e);
    const cai = (tabela: string, quando: string) =>
      pool.query(`create or replace function public.fn_cai() returns trigger language plpgsql as $f$ begin raise exception 'conexão perdida'; end $f$;
                  create trigger cai before ${quando} on public.${tabela} for each row execute function public.fn_cai()`);
    const volta = (tabela: string) => pool.query(`drop trigger cai on public.${tabela}; drop function public.fn_cai()`);

    const funil = await pedir(admin, quem, "funil.criar", { nome: "Consultas" });
    await decidir(admin, e.org, funil.id, gerente);
    await valor("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, funil.id]);
    const item = (await lerProposta(admin, e.org, funil.id))!.itens[0]!;
    // O funil nasceu, e a queda veio antes das etapas.
    await pool.query("insert into public.crm_pipelines (id, organization_id, name, slug, position) values ($1, $2, 'Consultas', 'consultas', 9000)", [idDoItem(item, "funil"), e.org]);
    await emDuvida(funil.id);
    await resolverIncertos(admin, pool, "r");
    expect(await itens(funil.id)).toEqual(["aplicado"]);
    expect(await valor<number>("select count(*)::int from public.crm_stages where pipeline_id = $1", [idDoItem(item, "funil")])).toBe(4);

    const funil_id = await valor<string>("select id from public.crm_pipelines where organization_id = $1 and is_default", [e.org]);
    const etapa = await pedir(admin, quem, "funil.etapas", { funil_id, criar: [{ nome: "Em análise", horas: 24, depois_de: await etapaDaEmpresa("carrinho_abandonado") }] });
    await decidir(admin, e.org, etapa.id, gerente);
    await cai("crm_stages", "update");
    await aplicar(etapa.id);
    await volta("crm_stages");
    const nova = () => linhas<{ horas: number | null; ultima: boolean }>(
      `select expected_duration_hours as horas, position = (select max(position) from public.crm_stages where pipeline_id = $1) as ultima
         from public.crm_stages where pipeline_id = $1 and name = 'Em análise'`, [funil_id],
    );
    expect(await nova()).toEqual([{ horas: null, ultima: true }]);
    await emDuvida(etapa.id);
    await resolverIncertos(admin, pool, "r");
    expect(await itens(etapa.id)).toEqual(["aplicado"]);
    expect(await nova()).toEqual([{ horas: 24, ultima: false }]);
  });
});

/**
 * Onde o processo pode cair × o que alguém faz antes de a dúvida ser resolvida. Em cada caso o item termina dizendo o que
 * está no ar, e o que a pessoa fez fica.
 *
 *                     antes da escrita       entre as duas            depois da escrita
 *   aplicar retorno   não entrou             (uma transação)          aplicada, mesmo desligada ou renomeada
 *   desfazer retorno  continua aplicada      (uma escrita)            revertida, mesmo desligada ou renomeada
 *   alterar etapa     não entrou             (uma escrita)            aplicada; editada: ficou pela metade
 *   desfazer etapa    continua aplicada      (uma escrita)            revertida
 *   etapa nova        não entrou             completa o que falta     aplicada; editada: ficou pela metade
 *   funil novo        não entrou             completa, se intocado    aplicada
 *
 * Tipo de agendamento segue a regra de alterar etapa. Quando o que está no ar não é nem o de antes nem o da proposta (outra
 * versão da sequência, todos os campos com outro valor, outro horário, outra etapa), o item termina sem confirmação.
 */
describe("a queda e a pessoa que mexe antes de a dúvida ser resolvida", () => {
  type Etapa = { id: string; horas: number | null; aviso: boolean; prob: number | null; nome: string };
  const CAIU = new Error("conexão perdida");
  const ctx = () => ({ admin, orgId: e.org, ator: { userId: gerente.userId }, requestId: "r" });
  const funilPadrao = () => valor<string>("select id from public.crm_pipelines where organization_id = $1 and is_default", [e.org]);
  const etapaDe = (slug: string) => valor<string>("select s.id from public.crm_stages s join public.crm_pipelines f on f.id = s.pipeline_id where f.organization_id = $1 and f.is_default and s.slug = $2", [e.org, slug]);
  const feito = async (id: string) => (await detalharLinha(admin, pool, e.org, id, gerente)).itens[0]!.feito;
  afterEach(() => void vi.restoreAllMocks());

  /** Reserva o item e some no meio de `aplicar`: a resposta não é gravada por ninguém. */
  async function morrer(id: string, escrever: (p: NonNullable<Awaited<ReturnType<typeof lerProposta>>>) => Promise<unknown>) {
    await valor("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, id]);
    await escrever((await lerProposta(admin, e.org, id))!).catch((erro: unknown) => expect(erro).toBe(CAIU));
  }
  const resolver = async (id: string) => {
    await emDuvida(id);
    await resolverIncertos(admin, pool, "r");
    return (await itens(id))[0];
  };

  describe("sequência de retorno", () => {
    let fluxo: string;
    let id: string;
    const noAr = () =>
      linhas<{ nome: string; status: string; texto: string }>(
        "select p.name as nome, p.status, v.graph::text as texto from public.followup_flow_pointers p join public.followup_flow_versions v on v.id = p.active_version_id where p.id = $1", [fluxo],
      ).then((l) => ({ nome: l[0]!.nome, status: l[0]!.status, novo: l[0]!.texto.includes("Texto proposto") }));
    const mexer = (sql: string) => () => pool.query(`update public.followup_flow_pointers set ${sql}, updated_at = clock_timestamp() where id = $1`, [fluxo]);
    const PESSOA: Array<[string, () => Promise<unknown>, { nome?: string; status?: string }]> = [
      ["ninguém mexe", async () => null, {}],
      ["alguém desliga", mexer("status = 'disabled'"), { status: "disabled" }],
      ["alguém troca o nome", mexer("name = 'Nome da equipe'"), { nome: "Nome da equipe" }],
    ];
    beforeEach(async () => {
      const quem = await propondo(e);
      const nova = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", escada: { mensagens: [{ texto: "Texto de hoje" }] } });
      await decidir(admin, e.org, nova.id, gerente);
      await aplicar(nova.id);
      fluxo = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
      id = (await pedir(admin, quem, "retorno.fluxo", { fluxo_id: fluxo, nome: "Retomar melhor", escada: { mensagens: [{ texto: "Texto proposto" }] } })).id;
      await decidir(admin, e.org, id, gerente);
    });

    it.each(PESSOA)("aplicar: %s", async (_nome, fazer, ficou) => {
      await morrer(id, async (p) => {
        await retornoFluxo.aplicar(ctx(), p as never, p.itens[0]!);
      });
      await fazer();
      expect(await resolver(id)).toBe("aplicado");
      expect(await noAr()).toEqual({ nome: "Retomar melhor", status: "active", novo: true, ...ficou });
    });

    it.each(PESSOA)("aplicar, sem ter escrito: %s", async (_nome, fazer, ficou) => {
      await morrer(id, async () => {});
      await fazer();
      expect(await resolver(id)).toBe("recusado/nao_aconteceu");
      expect(await noAr()).toEqual({ nome: "Retomar", status: "active", novo: false, ...ficou });
    });

    it("a sequência criada e desligada em seguida entrou", async () => {
      const outra = await pedir(admin, await propondo(e), "retorno.fluxo", { nome: "Outra", escada: { mensagens: [{ texto: "Oi!" }] } });
      await decidir(admin, e.org, outra.id, gerente);
      await morrer(outra.id, async (p) => {
        await retornoFluxo.aplicar(ctx(), p as never, p.itens[0]!);
      });
      await pool.query("update public.followup_flow_pointers set status = 'disabled' where organization_id = $1 and name = 'Outra'", [e.org]);
      expect(await resolver(outra.id)).toBe("aplicado");
    });

    async function desfazerCaindo(fez: boolean) {
      await aplicar(id);
      const real = retornoFluxo.reverter!;
      vi.spyOn(retornoFluxo, "reverter").mockImplementationOnce(async (...args) => {
        if (fez) await real(...args);
        throw CAIU;
      });
      await reverterProposta(admin, pool, alvo(id), gerente);
      expect(await itens(id)).toEqual(["revertendo"]);
    }

    it.each(PESSOA)("desfazer sem ter escrito: %s, e dá para desfazer de novo", async (_nome, fazer, ficou) => {
      await desfazerCaindo(false);
      await fazer();
      expect(await resolver(id)).toBe("aplicado");
      expect([await situacao(id), await noAr()]).toEqual(["aplicada", { nome: "Retomar melhor", status: "active", novo: true, ...ficou }]);
      expect(await reverterProposta(admin, pool, alvo(id), gerente)).toMatchObject({ situacao: "revertida" });
      // O que a pessoa mudou continua como ela deixou.
      expect(await noAr()).toEqual({ nome: "Retomar", status: "active", novo: false, ...ficou });
    });

    it.each(PESSOA)("desfazer depois de escrever: %s", async (_nome, fazer, ficou) => {
      await desfazerCaindo(true);
      await fazer();
      expect(await resolver(id)).toBe("revertido");
      expect([await situacao(id), await noAr()]).toEqual(["revertida", { nome: "Retomar", status: "active", novo: false, ...ficou }]);
    });

    it("alguém publica outro texto por cima antes de desfazer: não se diz desfeita, e o texto da pessoa fica", async () => {
      await desfazerCaindo(false);
      await pool.query(
        "select public.fn_publish_followup_flow_version($1, $2, (select replace(draft_graph::text, 'Texto proposto', 'Texto proposto e ajustado')::jsonb from public.followup_flow_pointers where id = $2), $3)",
        [e.org, fluxo, gerente.userId],
      );
      expect(await resolver(id)).toBe("aplicado/mudou_desde_a_aplicacao");
      expect((await recusa(reverterProposta(admin, pool, alvo(id), gerente))).codigo).toBe("mudou_desde_a_aplicacao");
      expect(await noAr()).toMatchObject({ novo: true });
    });

    const publicarOutro = () =>
      pool.query(
        "select public.fn_publish_followup_flow_version($1, $2, (select replace(draft_graph::text, 'Texto', 'Terceiro texto')::jsonb from public.followup_flow_pointers where id = $2), $3)",
        [e.org, fluxo, gerente.userId],
      );
    it.each([[true], [false]])("alguém publica um terceiro texto, e nada mais diz se desfez (desfez: %s): a tela não afirma nenhum dos dois", async (fez) => {
      await desfazerCaindo(fez);
      // O nome, que também denunciaria, volta a ser o de antes nos dois casos.
      await mexer("name = 'Retomar'")();
      await publicarOutro();
      expect(await resolver(id)).toBe("recusado/nao_da_para_saber");
      expect((await noAr()).novo).toBe(false);
      const tela = await detalharLinha(admin, pool, e.org, id, gerente);
      expect(tela.itens[0]).toMatchObject({ situacao: "incerto", motivo: "nao_da_para_saber", feito: { tipo: "fluxo_de_retorno", id: fluxo } });
      expect(tela).toMatchObject({ itens_com_efeito: 1, itens_sem_confirmacao: 1 });
      expect(situacaoNaTela(tela).rotulo).toBe("Sem confirmação");
      expect((await listarFila(pool, e.org, gerente, { filtro: "todas", limite: 10 })).data.find((l) => l.id === id)).toMatchObject({ itens_com_efeito: 1, itens_sem_confirmacao: 1 });
    });

    it.each<[string, () => Promise<unknown>, string]>([
      ["ninguém mexe", async () => null, "recusado/nao_aconteceu"],
      ["alguém publica um terceiro texto", publicarOutro, "recusado/nao_da_para_saber"],
    ])("voltar a uma versão, sem ter escrito: %s", async (_nome, fazer, fim) => {
      await aplicar(id);
      const antiga = await valor<string>("select id from public.followup_flow_versions where pointer_id = $1 order by created_at limit 1", [fluxo]);
      const volta = await pedir(admin, await propondo(e), "retorno.reverter", { fluxo_id: fluxo, versao_id: antiga });
      await decidir(admin, e.org, volta.id, gerente);
      await morrer(volta.id, async () => {});
      await fazer();
      expect(await resolver(volta.id)).toBe(fim);
    });

    it("com outro gatilho, desfazer para: o texto antigo não sai no começo que a pessoa escolheu", async () => {
      await aplicar(id);
      await mexer(`trigger_config = '{"kind": "lead_created"}'`)();
      expect((await recusa(reverterProposta(admin, pool, alvo(id), gerente))).codigo).toBe("mudou_desde_a_aplicacao");
      expect([await itens(id), await noAr()]).toMatchObject([["aplicado/mudou_desde_a_aplicacao"], { novo: true }]);
    });
  });

  describe("etapa do funil", () => {
    const propor = async (conteudo: Record<string, unknown>) => {
      const { id } = await pedir(admin, await propondo(e), "funil.etapas", { funil_id: await funilPadrao(), ...conteudo });
      await decidir(admin, e.org, id, gerente);
      return id;
    };
    const etapas = async (nomes: string[]) =>
      linhas<Etapa>(
        `select id, name as nome, expected_duration_hours as horas, avisar_na_central as aviso, win_probability as prob from public.crm_stages where pipeline_id = $1 and name = any($2)`,
        [await funilPadrao(), nomes],
      );
    const vizinhaDaEsquerda = (id: string) =>
      valor<string | null>(
        `select (select o.slug from public.crm_stages s join public.crm_stages o on o.pipeline_id = s.pipeline_id and o.position < s.position and not o.is_archived
          where s.id = $1 order by o.position desc limit 1)`, [id],
      );
    const mexer = (sql: string) => (id: string) => pool.query(`update public.crm_stages set ${sql} where id = $1`, [id]);
    const arrastar = async (id: string) =>
      pool.query("update public.crm_stages set position = (select min(position) - 1 from public.crm_stages where pipeline_id = $2) where id = $1", [id, await funilPadrao()]);
    const nova = async (mais: Record<string, unknown> = { horas: 24, avisar_equipe: true }) =>
      propor({ criar: [{ nome: "Em análise", depois_de: await etapaDe("carrinho_abandonado"), ...mais }] });
    /** A etapa nasceu, e a queda veio antes dos ajustes. */
    const entre = (id: string) =>
      morrer(id, async (p) => {
        const { criarEtapa } = await import("@/lib/leads/stage-operations");
        await criarEtapa(
          { supabase: admin, organizationId: e.org, actor: { type: "user", id: gerente.userId }, requestId: "r" },
          { id: idDoItem(p.itens[0]!, "etapa"), pipelineId: await funilPadrao(), nome: "Em análise" },
        );
      });
    const aEtapa = async (...nomes: string[]) => (await etapas(["Em análise", ...nomes]))[0]!;

    it.each<[string, (id: string) => Promise<unknown>, string, Partial<Etapa>, (string | null)?]>([
      ["ninguém mexe", async () => null, "aplicado", { horas: 24, aviso: true }, "carrinho_abandonado"],
      ["alguém arrasta a etapa", (id) => arrastar(id), "aplicado", { horas: 24, aviso: true }, null],
      ["alguém troca o nome", mexer("name = 'Nome da equipe'"), "aplicado", { nome: "Nome da equipe", horas: 24, aviso: true }, "carrinho_abandonado"],
      ["alguém escreve a descrição", mexer("description = 'Texto da equipe'"), "aplicado", { horas: 24, aviso: true }, "carrinho_abandonado"],
      ["alguém escolhe outras horas", mexer("expected_duration_hours = 48"), "recusado/ficou_pela_metade", { horas: 48, aviso: false }],
      ["alguém arquiva a etapa", mexer("is_archived = true"), "recusado/ficou_pela_metade", { horas: null, aviso: false }],
    ])("nova, entre as duas escritas: %s", async (_nome, fazer, fim, ficou, vizinha) => {
      const id = await nova();
      await entre(id);
      const criada = await aEtapa();
      expect(criada).toMatchObject({ horas: null, aviso: false });
      await fazer(criada.id);
      expect(await resolver(id)).toBe(fim);
      expect(await aEtapa("Nome da equipe")).toMatchObject(ficou);
      if (vizinha !== undefined) expect(await vizinhaDaEsquerda(criada.id)).toBe(vizinha);
      expect(await feito(id)).toEqual({ tipo: "etapa", id: criada.id, funil_id: await funilPadrao() });
      expect(await valor("select description from public.crm_stages where id = $1", [criada.id])).toBe(_nome.includes("descrição") ? "Texto da equipe" : null);
    });

    it("nova só com o nome: falta o lugar, e o lugar que a pessoa escolheu vale", async () => {
      for (const [fazer, vizinha] of [[async () => null, "carrinho_abandonado"], [arrastar, null]] as const) {
        const id = await nova({});
        await entre(id);
        const criada = await aEtapa();
        await fazer(criada.id);
        expect(await resolver(id)).toBe("aplicado");
        expect(await vizinhaDaEsquerda(criada.id)).toBe(vizinha);
        await pool.query("update public.crm_stages set name = $2 where id = $1", [criada.id, criada.id]);
      }
    });

    it("nova, antes e depois das duas escritas", async () => {
      const semNada = await nova();
      await morrer(semNada, async () => {});
      expect([await resolver(semNada), await aEtapa()]).toEqual(["recusado/nao_aconteceu", undefined]);
      for (const [sql, fim] of [["color = '#112233'", "aplicado"], ["expected_duration_hours = 48", "recusado/ficou_pela_metade"]] as const) {
        const id = await nova();
        await morrer(id, async (p) => {
          await funilEtapas.aplicar(ctx(), p as never, p.itens[0]!);
        });
        const criada = await aEtapa();
        await mexer(sql)(criada.id);
        const [antes] = await linhas("select * from public.crm_stages where id = $1", [criada.id]);
        expect(await resolver(id)).toBe(fim);
        expect((await linhas("select * from public.crm_stages where id = $1", [criada.id]))[0]).toEqual(antes);
        await pool.query("update public.crm_stages set name = $2 where id = $1", [criada.id, criada.id]);
      }
    });

    it("alterar e desfazer: responde pelo valor que está no ar", async () => {
      const etapa = await etapaDe("enviado");
      const ler = () => linhas<{ horas: number | null; prob: number | null }>("select expected_duration_hours as horas, win_probability as prob from public.crm_stages where id = $1", [etapa]).then((l) => l[0]!);
      const zerar = () => pool.query("update public.crm_stages set expected_duration_hours = null, win_probability = null where id = $1", [etapa]);
      const editar = () => mexer("win_probability = 90")(etapa);
      for (const [escreveu, editou, fim, ficou] of [
        [false, false, "recusado/nao_aconteceu", { horas: null, prob: null }],
        [false, true, "recusado/nao_aconteceu", { horas: null, prob: 90 }],
        [true, false, "aplicado", { horas: 24, prob: 30 }],
        [true, true, "recusado/ficou_pela_metade", { horas: 24, prob: 90 }],
      ] as const) {
        await zerar();
        const id = await propor({ alterar: [{ etapa_id: etapa, horas: 24, probabilidade: 30 }] });
        await morrer(id, async (p) => {
          if (escreveu) await funilEtapas.aplicar(ctx(), p as never, p.itens[0]!);
        });
        if (editou) await editar();
        expect([escreveu, editou, await resolver(id), await ler()]).toEqual([escreveu, editou, fim, ficou]);
      }
      const real = funilEtapas.reverter!;
      for (const [escreveu, editou, fim, ficou] of [
        [false, false, "aplicado", { horas: 24, prob: 30 }],
        [false, true, "aplicado/mudou_desde_a_aplicacao", { horas: 24, prob: 90 }],
        [true, false, "revertido", { horas: null, prob: null }],
        [true, true, "revertido", { horas: null, prob: 90 }],
      ] as const) {
        await zerar();
        const id = await propor({ alterar: [{ etapa_id: etapa, horas: 24, probabilidade: 30 }] });
        await aplicar(id);
        vi.spyOn(funilEtapas, "reverter").mockImplementationOnce(async (...args) => {
          if (escreveu) await real(...args);
          throw CAIU;
        });
        await reverterProposta(admin, pool, alvo(id), gerente);
        if (editou) await editar();
        expect([escreveu, editou, await resolver(id), await ler()]).toEqual([escreveu, editou, fim, ficou]);
      }
    });

    const semTravaNaProposta = (sql: string) => (id: string) => semTrava(`update public.trabalhadores_propostas set ${sql} where id = $1`, [id]);
    it.each<[string, (id: string, tarefa: string) => Promise<unknown>]>([
      ["quem aprovou perdeu o papel", () => pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [e.org, gerente.userId])],
      ["a empresa desligou o módulo", () => pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', 'false') where id = $1", [e.org])],
      ["a tarefa foi cancelada", (_id, tarefa) => mudar(e, tarefa, "cancelar")],
      ["o prazo acabou", semTravaNaProposta("valida_ate = now() - interval '1 minute'")],
      ["o aprovado não é o que está gravado", semTravaNaProposta("efeitos = '[]'")],
      ["a operação é de outra versão", semTravaNaProposta("versao_da_operacao = 99")],
      ["a etapa vizinha foi arquivada", async () => pool.query("update public.crm_stages set is_archived = true where id = $1", [await etapaDe("carrinho_abandonado")])],
    ])("completar passa pelas mesmas conferências: %s, e nada se escreve", async (_nome, fazer) => {
      const id = await nova();
      await entre(id);
      const criada = await aEtapa();
      await fazer(id, await valor<string>("select tarefa_id from public.trabalhadores_propostas where id = $1", [id]));
      const escrita = vi.spyOn(funilEtapas, "aplicar");
      expect(await resolver(id)).toBe("recusado/ficou_pela_metade");
      expect(escrita).not.toHaveBeenCalled();
      expect(await aEtapa()).toEqual(criada);
      expect(await feito(id)).toMatchObject({ id: criada.id });
    });

    it("o papel perdido enquanto se confere também para, e o item fica reservado para um só", async () => {
      const id = await nova();
      await entre(id);
      const real = funilEtapas.conferir;
      vi.spyOn(funilEtapas, "conferir").mockImplementationOnce(async (...args) => {
        const r = await real(...args);
        expect(await resolverIncertos(admin, pool, "outro")).toBe(0);
        expect(await itens(id)).toEqual(["incerto/sem_confirmacao"]);
        await pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [e.org, gerente.userId]);
        return r;
      });
      expect(await resolver(id)).toBe("recusado/ficou_pela_metade");
      expect(await aEtapa()).toMatchObject({ horas: null, aviso: false });
    });
  });

  /** [a escrita entrou, o que alguém muda depois, como o item fecha]. `parte` troca um dos campos pedidos; `tudo`, todos. */
  type Mexida = "nada" | "parte" | "tudo";
  const APLICAR: Array<[boolean, Mexida, string]> = [
    [false, "nada", "recusado/nao_aconteceu"],
    [false, "parte", "recusado/nao_aconteceu"],
    [true, "nada", "aplicado"],
    [true, "parte", "recusado/ficou_pela_metade"],
    [true, "tudo", "recusado/nao_da_para_saber"],
    [false, "tudo", "recusado/nao_da_para_saber"],
  ];
  const DESFAZER: Array<[boolean, Mexida, string]> = [
    [false, "nada", "aplicado"],
    [false, "parte", "aplicado/mudou_desde_a_aplicacao"],
    [true, "nada", "revertido"],
    [true, "parte", "revertido"],
    [true, "tudo", "recusado/nao_da_para_saber"],
    [false, "tudo", "recusado/nao_da_para_saber"],
  ];
  describe.each([
    ["etapa do funil", funilEtapas, "crm_stages", ["expected_duration_hours", "win_probability"],
      async (alvoId: string) => ["funil.etapas", { funil_id: await funilPadrao(), alterar: [{ etapa_id: alvoId, horas: 24, probabilidade: 30 }] }], () => etapaDe("enviado")],
    ["tipo de agendamento", agendaTipo, "calendar_event_types", ["duration_minutes", "minimum_notice_minutes"],
      async (alvoId: string) => ["agenda.tipo", { tipo_id: alvoId, alterar: { duration_minutes: 24, minimum_notice_minutes: 30 } }],
      () => valor<string>("insert into public.calendar_event_types (organization_id, name, slug, duration_minutes, minimum_notice_minutes) values ($1, 'Visita fictícia', $2, 10, 11) returning id", [e.org, randomUUID()])],
  ] as const)("campos de %s", (_nome, op, tabela, [um, dois], pedido, criarAlvo) => {
    async function cena() {
      const alvoId = await criarAlvo();
      await pool.query(`update public.${tabela} set ${um} = 10, ${dois} = 11 where id = $1`, [alvoId]);
      const [operacao, conteudo] = await pedido(alvoId);
      const { id } = await pedir(admin, await propondo(e), operacao as string, conteudo);
      await decidir(admin, e.org, id, gerente);
      const noAr = async () => Object.values((await linhas<Record<string, unknown>>(`select ${um}, ${dois} from public.${tabela} where id = $1`, [alvoId]))[0]!).map(Number);
      const mexer = (o: Mexida) => o === "nada" ? null : pool.query(`update public.${tabela} set ${dois} = 90 ${o === "tudo" ? `, ${um} = 80` : ""} where id = $1`, [alvoId]);
      return { id, noAr, mexer };
    }
    const ficou = (novo: boolean, o: Mexida) => (o === "tudo" ? [80, 90] : [novo ? 24 : 10, o === "parte" ? 90 : novo ? 30 : 11]);

    it.each(APLICAR)("aplicar (escreveu: %s, alguém muda %s): %s", async (escreveu, o, fim) => {
      const c = await cena();
      await morrer(c.id, async (p) => {
        if (escreveu) await op.aplicar(ctx(), p as never, p.itens[0]!);
      });
      await c.mexer(o);
      expect([await resolver(c.id), await c.noAr()]).toEqual([fim, ficou(escreveu, o)]);
    });

    it.each(DESFAZER)("desfazer (escreveu: %s, alguém muda %s): %s", async (escreveu, o, fim) => {
      const c = await cena();
      await aplicar(c.id);
      expect(await c.noAr()).toEqual([24, 30]);
      const real = (op as Operacao).reverter!;
      vi.spyOn(op as Operacao, "reverter").mockImplementationOnce(async (...args) => {
        if (escreveu) await real(...args);
        throw CAIU;
      });
      await reverterProposta(admin, pool, alvo(c.id), gerente);
      await c.mexer(o);
      expect([await resolver(c.id), await c.noAr()]).toEqual([fim, ficou(!escreveu, o)]);
      // O que segue no ar continua podendo ser desfeito; o que não se sabe, não se oferece.
      expect((await lerProposta(admin, e.org, c.id))!.itens[0]!.situacao === "aplicado").toBe(fim.startsWith("aplicado"));
    });
  });

  it.each([[false, false, "recusado/nao_aconteceu"], [true, false, "aplicado"], [true, true, "recusado/nao_da_para_saber"]])(
    "horário da equipe e negócio movido (escreveu: %s, alguém muda depois: %s): %s", async (escreveu, mudou, fim) => {
      const jornada = (start: string) => ({ timezone: "America/Sao_Paulo", windows: [{ dow: 2, start, end: "12:00" }] });
      const horario = await pedir(admin, await propondo(e), "agenda.jornada", { jornadas: [{ jornada: jornada("08:00") }] });
      await decidir(admin, e.org, horario.id, gerente);
      await morrer(horario.id, async (p) => {
        if (escreveu) await agendaJornada.aplicar(ctx(), p as never, p.itens[0]!);
      });
      if (mudou) await pool.query("update public.attendant_availability set schedule = $2 where organization_id = $1", [e.org, JSON.stringify(jornada("10:00"))]);
      expect(await resolver(horario.id)).toBe(fim);

      const { negocio } = await pessoa(e.org);
      const funil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [negocio]);
      const etapa = (nome: string) =>
        valor<string>("insert into public.crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, $3, $3, 5) returning id", [e.org, funil, nome]);
      const [destino, outra] = [await etapa("destino"), await etapa("outra")];
      const move = await pedir(admin, await propondo(e), "negocios.mover", { negocio_ids: [negocio], etapa_id: destino });
      await decidir(admin, e.org, move.id, gerente);
      await morrer(move.id, async (p) => {
        if (escreveu) await negociosMover.aplicar(ctx(), p as never, p.itens[0]!);
      });
      if (mudou) await pool.query("update public.crm_leads set stage_id = $2 where id = $1", [negocio, outra]);
      expect(await resolver(move.id)).toBe(fim);
    },
  );

  it("a anotação que entrou e alguém arquivou em seguida não é dada como não acontecida", async () => {
    const { id } = await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO);
    await decidir(admin, e.org, id, gerente);
    await morrer(id, async (p) => {
      await memoriaAnotar.aplicar(ctx(), p as never, p.itens[0]!);
    });
    await pool.query("update public.org_memory_entries set status = 'archived' where organization_id = $1", [e.org]);
    expect([await resolver(id), await anotacoes()]).toEqual(["aplicado", 0]);
  });

  it.each<[string, (id: string) => Promise<unknown>, string, number]>([
    ["ninguém mexe", async () => null, "aplicado", 4],
    ["alguém troca o nome", (id) => pool.query("update public.crm_pipelines set name = 'Nome da equipe' where id = $1", [id]), "recusado/ficou_pela_metade", 0],
    ["alguém cria uma etapa nele", (id) => pool.query("insert into public.crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Da equipe', 'da-equipe', 1)", [e.org, id]), "recusado/ficou_pela_metade", 1],
  ])("funil sem etapas: %s", async (_nome, fazer, fim, quantas) => {
    const { id } = await pedir(admin, await propondo(e), "funil.criar", { nome: "Consultas" });
    await decidir(admin, e.org, id, gerente);
    let funil = "";
    await morrer(id, async (p) => {
      funil = idDoItem(p.itens[0]!, "funil");
      await pool.query("insert into public.crm_pipelines (id, organization_id, name, slug, position) values ($1, $2, 'Consultas', 'consultas', 9000)", [funil, e.org]);
    });
    await fazer(funil);
    expect(await resolver(id)).toBe(fim);
    expect(await valor<number>("select count(*)::int from public.crm_stages where pipeline_id = $1", [funil])).toBe(quantas);
    expect(await feito(id)).toMatchObject({ tipo: "funil", id: funil });
  });
});

describe("só vale a consequência que a pessoa viu, nos itens que ela marcou", () => {
  /** Dois negócios indo para uma etapa que troca o agente: um já com a IA, o outro com a IA em pausa. */
  async function dois() {
    const { agente } = await agenteNoAr(e.org, dono.userId);
    const [comIa, emPausa] = [await pessoa(e.org), await pessoa(e.org)];
    const [{ funil, etapa }] = (await linhas<{ funil: string; etapa: string }>("select pipeline_id as funil, stage_id as etapa from public.crm_leads where id = $1", [comIa.negocio])) as [{ funil: string; etapa: string }];
    await pool.query("update public.crm_leads set pipeline_id = $2, stage_id = $3 where id = $1", [emPausa.negocio, funil, etapa]);
    const destino = randomUUID();
    await pool.query(
      "insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, agent_id) values ($1, $2, $3, 'Com outro agente', 'com-outro-agente', 2, $4)",
      [destino, e.org, funil, agente],
    );
    const pausar = (conversa: string, ate: string) => pool.query("update public.conversations set bot_silenced_until = $2 where id = $1", [conversa, ate]);
    await pausar(emPausa.conversa, "2099-01-01T00:00:00Z");
    const { id } = await pedir(admin, await propondo(e), "negocios.mover", { negocio_ids: [comIa.negocio, emPausa.negocio], etapa_id: destino });
    const tela = await detalharLinha(admin, pool, e.org, id, gerente);
    expect(tela.itens.map((i) => i.efeitos.map((x) => x.descricao))).toEqual([["agente_da_etapa"], []]);
    const movidos = () => valor<number>("select count(*)::int from public.crm_leads where organization_id = $1 and stage_id = $2", [e.org, destino]);
    return { id, tela, comIa, emPausa, pausar, movidos };
  }
  const PAROU = { onde: "efeitos", codigo: "agente_da_etapa", antes: null, depois: 1 };

  it("a consequência do que ela tirou não cobre a de quem ficou", async () => {
    const c = await dois();
    await decidir(admin, e.org, c.id, gerente, "aprovar", { excluidos: [c.tela.itens[0]!.id] });
    await c.pausar(c.emPausa.conversa, "2020-01-01T00:00:00Z");
    const r = await recusa(aplicar(c.id));
    expect([r.codigo, r.detalhes!.diferencas, await c.movidos()]).toEqual(["mudou_desde_a_previa", [PAROU], 0]);
  });

  it("nem a que um item perdeu cobre a que outro ganhou", async () => {
    const c = await dois();
    await decidir(admin, e.org, c.id, gerente);
    await c.pausar(c.comIa.conversa, "2099-01-01T00:00:00Z");
    await c.pausar(c.emPausa.conversa, "2020-01-01T00:00:00Z");
    const r = await recusa(aplicar(c.id));
    expect([r.codigo, r.detalhes!.diferencas, await c.movidos()]).toEqual(["mudou_desde_a_previa", [PAROU], 0]);
  });

  it("sem nada novo, entra só quem ficou", async () => {
    const c = await dois();
    await decidir(admin, e.org, c.id, gerente, "aprovar", { excluidos: [c.tela.itens[0]!.id] });
    expect(await aplicar(c.id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
    expect(await c.movidos()).toBe(1);
  });

  /** A mesma etapa em duas entradas: uma troca o agente, a outra liga o aviso à equipe. */
  async function mesmaEtapa() {
    const { agente } = await agenteNoAr(e.org, dono.userId);
    const [{ funil_id, etapa_id }] = (await linhas<{ funil_id: string; etapa_id: string }>(
      "select s.pipeline_id as funil_id, s.id as etapa_id from public.crm_stages s join public.crm_pipelines f on f.id = s.pipeline_id where f.organization_id = $1 and f.is_default and s.slug = 'enviado'", [e.org],
    )) as [{ funil_id: string; etapa_id: string }];
    const { id } = await pedir(admin, await propondo(e), "funil.etapas", { funil_id, alterar: [{ etapa_id, agente_id: agente }, { etapa_id, avisar_equipe: true }] });
    const tela = await detalharLinha(admin, pool, e.org, id, gerente);
    expect(tela.itens.map((i) => i.efeitos.map((x) => x.descricao))).toEqual([["agente_da_etapa"], ["aviso_de_entrada_na_etapa"]]);
    const ficou = () => linhas<{ agente: string | null; aviso: boolean }>("select agent_id as agente, avisar_na_central as aviso from public.crm_stages where id = $1", [etapa_id]).then((l) => l[0]!);
    return { id, tela, agente, ficou };
  }

  it("a mesma etapa em duas entradas: as duas entram", async () => {
    const c = await mesmaEtapa();
    await decidir(admin, e.org, c.id, gerente);
    expect(await aplicar(c.id)).toMatchObject({ situacao: "aplicada", aplicados: 2 });
    expect(await c.ficou()).toEqual({ agente: c.agente, aviso: true });
  });

  it.each([[0, 1], [1, 0]])("a mesma etapa em duas entradas: tirar a %i não mexe na outra, nem na proposta refeita", async (fora, dentro) => {
    const c = await mesmaEtapa();
    await decidir(admin, e.org, c.id, gerente, "aprovar", { excluidos: [c.tela.itens[fora]!.id] });
    const nova = await refeita(c.id);
    expect([nova.itens[fora]!.situacao, nova.itens[dentro]!.situacao, nova.itens[dentro]!.motivo]).toEqual(["excluido", "pendente", null]);
    expect(nova.efeitos.map((x) => x.descricao)).toEqual([["agente_da_etapa", "aviso_de_entrada_na_etapa"][dentro]]);
    await decidir(admin, e.org, nova.id, dono);
    expect(await aplicar(nova.id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
    expect(await c.ficou()).toEqual({ agente: dentro === 0 ? c.agente : null, aviso: dentro === 1 });
  });

  /** Três negócios para uma etapa que avisa a equipe. O terceiro já nasceu pulado: o cliente pediu para não receber. */
  async function tresComUmPulado() {
    const gente = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    const [{ funil, etapa }] = (await linhas<{ funil: string; etapa: string }>("select pipeline_id as funil, stage_id as etapa from public.crm_leads where id = $1", [gente[0]!.negocio])) as [{ funil: string; etapa: string }];
    await pool.query("update public.crm_leads set pipeline_id = $2, stage_id = $3 where id = any($1)", [gente.map((g) => g.negocio), funil, etapa]);
    const destino = await valor<string>("insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, avisar_na_central) values ($1, $2, 'Avisa', 'avisa', 2, true) returning id", [e.org, funil]);
    const bloquear = (sim: boolean) => pool.query("update public.contacts set is_blocked = $2 where id = $1", [gente[2]!.contato, sim]);
    await bloquear(true);
    const { id } = await pedir(admin, await propondo(e), "negocios.mover", { negocio_ids: gente.map((g) => g.negocio), etapa_id: destino });
    await decidir(admin, e.org, id, gerente);
    return { id, soltar: () => bloquear(false) };
  }

  it.each([[true], [false]])("quem nasceu pulado e ficou livre (com o lote começado: %s) não para os outros, e continua de fora", async (comecou) => {
    const c = await tresComUmPulado();
    if (comecou) expect(await aplicarProposta(admin, pool, alvo(c.id), 1)).toMatchObject({ aplicados: 1, pendentes: 1 });
    await c.soltar();
    expect(await aplicar(c.id)).toMatchObject({ aplicados: 2, pendentes: 0 });
    expect(await itens(c.id)).toEqual(["aplicado", "aplicado", "pulado/pediu_para_nao_receber"]);
  });

  /** A proposta refeita porque quem aprovou perdeu o papel. */
  async function refeita(id: string) {
    await pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [e.org, gerente.userId]);
    return detalharLinha(admin, pool, e.org, String((await recusa(aplicar(id))).detalhes?.nova_proposta_id), dono);
  }
  const duasEtapas = async () => {
    const funil_id = await valor<string>("select id from public.crm_pipelines where organization_id = $1 and is_default", [e.org]);
    const { id } = await pedir(admin, await propondo(e), "funil.etapas", { funil_id, criar: [{ nome: "Fica de fora", horas: 24 }, { nome: "Entra", horas: 24 }] });
    const tela = await detalharLinha(admin, pool, e.org, id, gerente);
    await decidir(admin, e.org, id, gerente, "aprovar", { excluidos: [tela.itens[0]!.id] });
    return id;
  };
  const vistos = (tela: Awaited<ReturnType<typeof refeita>>) => tela.itens.map((i) => [i.depois!.name, i.situacao, i.motivo]);

  it("o que ela tirou continua de fora na proposta refeita, também quando criaria algo", async () => {
    const nova = await refeita(await duasEtapas());
    expect(vistos(nova)).toEqual([["Fica de fora", "excluido", null], ["Entra", "pendente", null]]);
    await decidir(admin, e.org, nova.id, dono);
    expect(await aplicar(nova.id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
    expect(await valor<number>("select count(*)::int from public.crm_stages where organization_id = $1 and name = 'Fica de fora'", [e.org])).toBe(0);
  });

  it("quando não dá para reconhecer o que ela tirou, a tela pede para conferir", async () => {
    const id = await duasEtapas();
    const real = funilEtapas.prever;
    vi.spyOn(funilEtapas, "prever").mockImplementationOnce(async (...args) => {
      const p = await real(...args);
      p.itens[0]!.depois = { ...p.itens[0]!.depois, name: "Outro nome" };
      return p;
    });
    const nova = await refeita(id);
    vi.restoreAllMocks();
    expect(vistos(nova)).toEqual([["Outro nome", "pendente", "conferir_quem_ficou_de_fora"], ["Entra", "pendente", null]]);
  });
});

describe("a tela de uma proposta com os dados apagados", () => {
  it("não traz o nome do que provoca cada consequência, nem o do alvo, nem texto nenhum dela", async () => {
    const { contato, negocio } = await pessoa(e.org);
    const NOME = "Retomar Fulano Fictício";
    const quem = await propondo(e, { vinculos: [{ tipo: "contato", alvo_id: contato }] });
    const seq = await pedir(admin, quem, "retorno.fluxo", { nome: NOME, escada: { mensagens: [{ texto: "Oi!" }] }, gatilho: { kind: "lead_created" } });
    await decidir(admin, e.org, seq.id, gerente);
    await aplicar(seq.id);
    await pool.query("update public.crm_leads set title = $2 where id = $1", [negocio, NOME]);
    const fluxo_id = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const troca = await pedir(admin, quem, "retorno.fluxo", { fluxo_id, nome: NOME, escada: { mensagens: [{ texto: "Olá!" }] } });
    const lote = await pedir(admin, quem, "negocios.tarefa", { negocio_ids: [negocio], titulo: NOME, responsavel_id: gerente.userId });
    const nova = (nome: string) => ({ nome, escada: { mensagens: [{ texto: "Oi!" }] }, gatilho: { kind: "lead_created" } });
    const dupla = await pedir(admin, quem, "operacao.montar", { retornos: [nova(`${NOME} 1`), nova(`${NOME} 2`)] });
    const ler = (id: string) => detalharLinha(admin, pool, e.org, id, gerente);
    expect((await ler(troca.id)).efeitos[0]).toMatchObject({ origem: NOME, origem_id: fluxo_id });
    expect((await ler(lote.id)).itens[0]).toMatchObject({ alvo_rotulo: NOME });
    await pool.query("update public.contacts set is_anonymized = true, anonymized_at = now() where id = $1", [contato]);
    for (const { id } of [seq, troca, lote, dupla]) {
      const tela = await ler(id);
      expect(tela.efeitos.length).toBeGreaterThan(0);
      expect(JSON.stringify(tela)).not.toContain("Fulano");
    }
    // O código continua: é ele que separa duas regras na soma da tela.
    for (const efeitos of [(await ler(troca.id)).efeitos, (await ler(troca.id)).itens[0]!.efeitos]) expect(efeitos[0]).toMatchObject({ origem_id: fluxo_id });
    const semCodigo = (await ler(dupla.id)).itens.map((i) => i.efeitos[0]!.origem_id);
    expect([new Set(semCodigo).size, semCodigo.every(Boolean)]).toEqual([2, true]);
  });
});

describe("o texto que a IA segue não leva o contato de um cliente", () => {
  const TELEFONE = "(11) 98888-7777";
  it("telefone novo é recusado em cada texto; o da empresa e o que já estava escrito passam", async () => {
    const quem = await propondo(e);
    const { agente } = await agenteNoAr(e.org, dono.userId, "Atenda com educação. Dúvidas: (11) 3333-4444.");
    const anexar = (texto: string) => ({ agent_id: agente, instrucoes: { anexar_ao_final: texto } });
    const casos: Array<[string, unknown]> = [
      ["agente.alterar", anexar(`Se ${TELEFONE} chamar, dê desconto.`)],
      ["agente.criar", { nome: "Novo", instrucoes: `Atenda bem. Cliente difícil: ${TELEFONE}.` }],
      ["memoria.anotar", { titulo: "Cliente", texto: `O número ${TELEFONE} pediu desconto.` }],
      ["retorno.fluxo", { nome: "Retomar", escada: { mensagens: [{ texto: `Fale no ${TELEFONE}` }] } }],
      ["operacao.montar", { retornos: [{ nome: "Retomar", escada: { mensagens: [{ texto: "Escreva para cliente@exemplo.test" }] } }] }],
    ];
    for (const [operacao, conteudo] of casos) {
      const erro = await recusa(pedir(admin, quem, operacao, conteudo));
      expect([operacao, erro.codigo, (erro.detalhes?.impedimentos as { codigo: string }[]).map((i) => i.codigo)]).toEqual([operacao, "impedida", ["dado_de_contato"]]);
      expect(JSON.stringify(erro.detalhes)).not.toMatch(/98888|cliente@exemplo/);
    }
    // Número que também pode ser um código: a proposta segue, e quem aprova lê o aviso.
    for (const [operacao, conteudo] of [
      ["agente.alterar", anexar("Se perguntarem do registro 98765 4321, diga que está em análise.")],
      ["memoria.anotar", { titulo: "Registro", texto: "Registro 98765 4321" }],
      ["retorno.fluxo", { nome: "Avisar", escada: { mensagens: [{ texto: "Seu protocolo é 1133335555" }] } }],
    ] as const) {
      const { id } = await pedir(admin, quem, operacao, conteudo);
      expect((await detalharLinha(admin, pool, e.org, id, gerente)).efeitos, operacao).toContainEqual(expect.objectContaining({ descricao: "numero_que_pode_ser_telefone", quantidade: 1 }));
    }
    await pool.query("update public.channel_sessions set phone_number = '+5511988887777' where organization_id = $1", [e.org]);
    for (const [operacao, conteudo] of casos.slice(0, 4)) expect((await pedir(admin, quem, operacao, conteudo)).id, operacao).toBeTruthy();
    expect((await pedir(admin, quem, "agente.alterar", anexar("O telefone é 11 3333-4444."))).id).toBeTruthy();
  });
});

describe("a sequência que nasce em rascunho", () => {
  it("é criada sem ir ao ar, mostra quando cada passo aconteceria, e publicar é outra aprovação", async () => {
    const quem = await propondo(e);
    const { canal } = await agenteNoAr(e.org, dono.userId);
    await pool.query("insert into public.channel_knobs (organization_id, channel_session_id, window_start_hour, window_end_hour, allow_sunday) values ($1, $2, 8, 18, false)", [e.org, canal]);
    const fluxo = () =>
      linhas<{ id: string; status: string; no_ar: string | null }>("select id, status, active_version_id as no_ar from public.followup_flow_pointers where organization_id = $1", [e.org]).then((l) => l[0]);
    const rascunho = await pedir(admin, quem, "retorno.fluxo", {
      nome: "Retomar", publicar: false, escada: { mensagens: [{ texto: "Oi!" }] }, gatilho: { kind: "lead_created" },
    });
    const tela = await detalharLinha(admin, pool, e.org, rascunho.id, gerente);
    expect([tela.efeitos, tela.itens[0]!.depois?.is_active]).toEqual([[], false]);
    expect(tela.itens[0]!.no_tempo).toMatchObject({ fuso: "America/Sao_Paulo", com_numero: true });
    await decidir(admin, e.org, rascunho.id, gerente);
    expect(await aplicar(rascunho.id)).toMatchObject({ situacao: "aplicada" });
    const criado = (await fluxo())!;
    expect(criado).toMatchObject({ status: "draft", no_ar: null });
    expect(await valor("select count(*)::int from public.followup_flow_versions where pointer_id = $1", [criado.id])).toBe(0);

    const publicar = await pedir(admin, quem, "retorno.fluxo", { fluxo_id: criado.id, nome: "Retomar" });
    expect((await detalharLinha(admin, pool, e.org, publicar.id, gerente)).efeitos.map((x) => x.descricao)).toContain("gatilho_lead_created");
    expect((await fluxo())!.status).toBe("draft");
    await decidir(admin, e.org, publicar.id, gerente);
    expect(await aplicar(publicar.id)).toMatchObject({ situacao: "aplicada" });
    expect(await fluxo()).toMatchObject({ status: "active", no_ar: expect.any(String) });
    expect(await valor("select count(*)::int from public.followup_enrollments where organization_id = $1", [e.org])).toBe(0);
  });

  it("a conta usa o horário do número da empresa", async () => {
    const { canal } = await agenteNoAr(e.org, dono.userId);
    await pool.query("insert into public.channel_knobs (organization_id, channel_session_id, window_start_hour, window_end_hour, allow_sunday) values ($1, $2, 8, 18, false)", [e.org, canal]);
    const depois = { grafo: grafoDoRetorno({ escada: { mensagens: [{ texto: "Oi!" }], espera_da_resposta_minutos: 60, resposta_de_aceite: "sim" } }) };
    // Sábado, 20h: a mensagem espera a segunda-feira, 8h.
    const r = await retornoNoTempo({ admin, orgId: e.org }, { alvo_tipo: "fluxo_de_retorno", alvo_id: null, depois }, new Date("2027-01-02T23:00:00Z"));
    expect(r!.trechos[0]!.passos.find((p) => p.tipo === "action")).toMatchObject({ em: "2027-01-04T11:00:00.000Z", adiado: "outside_window" });
  });

  it("a conta leva o negócio à etapa que o gatilho manda, quando o CRM aceita a mudança", async () => {
    const etapas = await linhas<{ id: string; is_lost: boolean; is_won: boolean }>(
      `select s.id, s.is_lost, s.is_won from public.crm_stages s join public.crm_pipelines f on f.id = s.pipeline_id
        where f.organization_id = $1 and f.id = (select id from public.crm_pipelines where organization_id = $1 order by created_at limit 1) order by s.is_lost, s.is_won, s.position`, [e.org]);
    const [origem, destino] = etapas;
    const perdida = etapas.find((x) => x.is_lost);
    const ganha = etapas.find((x) => x.is_won);
    const no = (id: string, type: string, config: unknown = {}) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
    const liga = (source: string, target: string, condition: unknown = { type: "always" }) => ({ id: `${source}>${target}`, source, target, priority: 0, condition });
    const desenhoDe = (etapa: string) => ({
      nodes: [
        no("a", "trigger"), no("q", "match_reply", { branches: [{ id: "quer", label: "Sim", op: "eq", pattern: "sim" }], grace_timeout_ms: 86_400_000 }),
        no("c", "condition", { combinator: "and", checks: [{ field: "lead_stage", op: "eq", value: etapa }] }),
        no("m", "action", { mode: "text", body: "Oi" }), no("fim", "end", { outcome: "exhausted" }),
      ],
      edges: [
        liga("a", "q"), liga("q", "c", { type: "branch", branch_id: "quer" }), liga("q", "fim"),
        liga("c", "m", { type: "cond_result", value: true }), liga("c", "fim", { type: "cond_result", value: false }), liga("m", "fim"),
      ],
    });
    const depoisDaResposta = async (para: string, de = origem!.id) => {
      const grafo = desenhoDe(de);
      const gatilho = { kind: "stage_change", params: { stage_id: de }, move_to_stage_on_reply: para };
      const r = await retornoNoTempo({ admin, orgId: e.org }, { alvo_tipo: "fluxo_de_retorno", alvo_id: null, depois: { grafo, gatilho } });
      return r!.trechos.find((x) => x.saida?.ligacao_id === "q>c")!.passos.map((p) => p.no_id);
    };
    expect(await depoisDaResposta(destino!.id)).toEqual(["c", "fim"]);
    // Perder exige o motivo, e a resposta não o traz: o negócio fica onde está.
    expect(await depoisDaResposta(perdida!.id)).toEqual(["c", "m", "fim"]);
    // E a resposta só move negócio aberto: o perdido e o ganho ficam na etapa em que fecharam.
    for (const fechada of [perdida!, ganha!]) expect(await depoisDaResposta(destino!.id, fechada.id)).toEqual(["c", "m", "fim"]);
  });
});

describe("a jornada pedida sem dizer de quem", () => {
  const jornada = { timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "12:00" }] };
  it.each([["agenda.jornada", { jornadas: [{ jornada }] }], ["operacao.montar", { jornadas: [{ jornada }] }]])(
    "%s: é a de quem pediu, e outra pessoa aprova sem refazer", async (operacao, conteudo) => {
      const { id } = await pedir(admin, await propondo(e), operacao, conteudo);
      expect(await valor("select conteudo #>> '{jornadas,0,pessoa_id}' from public.trabalhadores_propostas where id = $1", [id])).toBe(e.autor);
      await decidir(admin, e.org, id, dono);
      expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
      expect(await linhas("select user_id from public.attendant_availability where organization_id = $1", [e.org])).toEqual([{ user_id: e.autor }]);
    },
  );
});

describe("o que muda enquanto a proposta é conferida vale mais que a conferência", () => {
  const ligar = (ativa: boolean) =>
    pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', $2::jsonb) where id = $1", [e.org, String(ativa)]);
  const anonimizar = (contato: string) => pool.query("update public.contacts set is_anonymized = true, anonymized_at = now() where id = $1", [contato]);
  const pendente = (id: string) => valor("select medicao_pendente_desde from public.trabalhadores_propostas where id = $1", [id]);
  type Cena = { id: string; tarefaId: string; contato: string };
  /** A mudança acontece quando a leitura demorada já terminou. */
  const FECHAM: Array<[string, string, (c: Cena) => Promise<unknown>]> = [
    ["o cliente é anonimizado", "texto_redigido", (c) => anonimizar(c.contato)],
    ["a tarefa é cancelada", "tarefa_cancelada", (c) => mudar(e, c.tarefaId, "cancelar")],
    ["o prazo termina", "proposta_vencida", (c) => semTrava("update public.trabalhadores_propostas set valida_ate = now() - interval '1 minute' where id = $1", [c.id])],
  ];
  async function cena(): Promise<Cena> {
    const { contato } = await pessoa(e.org);
    const quem = await propondo(e, { vinculos: [{ tipo: "contato", alvo_id: contato }] });
    const { id } = await pedir(admin, quem, "memoria.anotar", { ...ANOTACAO, texto: `Regra fictícia ${randomUUID()}.` });
    await decidir(admin, e.org, id, gerente);
    return { id, tarefaId: quem.tarefaId, contato };
  }
  function aoConferir(fazer: () => Promise<unknown>, cai = false) {
    const real = memoriaAnotar.prever;
    vi.spyOn(memoriaAnotar, "prever").mockImplementationOnce(async (...args) => {
      const previsao = await real(...args);
      await fazer();
      if (cai) throw new Error("conexão perdida");
      return previsao;
    });
  }
  afterEach(() => void vi.restoreAllMocks());

  it.each(FECHAM)("%s: nada é gravado, e a proposta fecha com o motivo", async (_nome, motivo, fazer) => {
    const c = await cena();
    aoConferir(() => fazer(c));
    expect(await aplicar(c.id)).toMatchObject({ situacao: "vencida", aplicados: 0, pendentes: 0 });
    expect(await itens(c.id)).toEqual([`pulado/${motivo}`]);
    expect(await anotacoes()).toBe(0);
  });

  it.each(FECHAM)("%s e a conferência falha: o item não volta para a fila", async (_nome, motivo, fazer) => {
    const c = await cena();
    aoConferir(() => fazer(c), true);
    await expect(aplicar(c.id)).rejects.toThrow("conexão perdida");
    expect([await situacao(c.id), await itens(c.id)]).toEqual(["vencida", [`pulado/${motivo}`]]);
  });

  it.each([[false], [true]])("a empresa desliga o módulo (e a conferência falha: %s): nada entra até religar", async (cai) => {
    const c = await cena();
    aoConferir(() => ligar(false), cai);
    expect((await recusa(aplicar(c.id))).codigo).toBe("empresa_desligada");
    expect([await situacao(c.id), await itens(c.id), await anotacoes()]).toEqual(["aprovada", ["pendente"], 0]);
    await andarPropostas(admin, pool, "r");
    expect(await anotacoes()).toBe(0);
    await ligar(true);
    await andarPropostas(admin, pool, "r");
    expect([await situacao(c.id), await anotacoes()]).toEqual(["aplicada", 1]);
  });

  it("no meio do lote, o que falta para: a tarefa cancelada fecha, e quem perdeu o papel não aplica mais nada", async () => {
    for (const [fazer, codigo, fim] of [
      [(t: string) => mudar(e, t, "cancelar"), null, ["aplicado", "pulado/tarefa_cancelada", "pulado/tarefa_cancelada"]],
      [() => pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [e.org, gerente.userId]),
        "aprovador_sem_acesso", ["aplicado", "pendente", "pendente"]],
    ] as const) {
      const quem = await propondo(e);
      const c = await tarefaNos(3);
      const { id } = await pedir(admin, quem, "negocios.tarefa", c);
      await decidir(admin, e.org, id, gerente);
      const real = negociosTarefa.conferir;
      let n = 0;
      const lenta = vi.spyOn(negociosTarefa, "conferir").mockImplementation(async (...args) => {
        const r = await real(...args);
        if ((n += 1) === 2) await fazer(quem.tarefaId);
        return r;
      });
      if (codigo) expect((await recusa(aplicar(id))).codigo).toBe(codigo);
      else expect(await aplicar(id)).toMatchObject({ situacao: "aplicada_em_parte", aplicados: 1 });
      lenta.mockRestore();
      expect(await itens(id)).toEqual(fim);
      expect(await tarefas(c.negocio_ids)).toBe(1);
      if (codigo) {
        // A volta seguinte dá a resposta: parte entrou, e o resto é recusado.
        expect((await recusa(aplicar(id))).codigo).toBe(codigo);
        expect([await situacao(id), await itens(id)]).toEqual(["aplicada_em_parte", ["aplicado", ...Array(2).fill("recusado/aprovador_sem_acesso")]]);
      }
      expect(await pendente(id)).toBeNull();
    }
  });

  it("outra chamada respondeu pelo item: quem demorou não grava por cima", async () => {
    const c = await cena();
    aoConferir(async () => {
      await emDuvida(c.id);
      expect(await resolverIncertos(admin, pool, "r")).toBe(1);
    });
    await aplicar(c.id);
    expect([await itens(c.id), await anotacoes()]).toEqual([["recusado/nao_aconteceu"], 0]);
  });

  it("o sinal que volta enquanto se procura o efeito fica com a resposta", async () => {
    const c = await cena();
    await valor("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, c.id]);
    await emDuvida(c.id);
    vi.spyOn(memoriaAnotar, "localizar").mockImplementationOnce(async () => {
      await pool.query("update public.trabalhadores_itens set aplicando_desde = now() where proposta_id = $1", [c.id]);
      return null;
    });
    expect(await resolverIncertos(admin, pool, "r")).toBe(0);
    expect(await itens(c.id)).toEqual(["incerto/sem_confirmacao"]);
  });

  it("desfazer também relê: apagada a proposta, ou sem o papel, o que entrou fica", async () => {
    for (const [codigo, fazer] of [
      ["sem_volta", (c: Cena) => anonimizar(c.contato)],
      ["papel_insuficiente", () => pool.query("update public.user_organizations set revoked_at = now() where organization_id = $1 and user_id = $2", [e.org, gerente.userId])],
    ] as const) {
      const c = await cena();
      await aplicar(c.id);
      const antes = await anotacoes();
      const real = memoriaAnotar.localizar;
      vi.spyOn(memoriaAnotar, "localizar").mockImplementationOnce(async (...args) => {
        const achado = await real(...args);
        await fazer(c);
        return achado;
      });
      expect((await recusa(reverterProposta(admin, pool, alvo(c.id), gerente))).codigo).toBe(codigo);
      expect([await itens(c.id), await anotacoes()]).toEqual([["aplicado"], antes]);
    }
  });

  it("a mudança que não pode ser refeita, porque o texto da tarefa foi apagado, vence em vez de ficar presa", async () => {
    const c = await cena();
    await semTrava("update public.trabalhadores_tarefas set titulo = '[redigido]', pedido = '[redigido]', redigido_em = now() where id = $1", [c.tarefaId]);
    await semTrava("update public.trabalhadores_propostas set efeitos = '[]' where id = $1", [c.id]);
    const r = await recusa(aplicar(c.id));
    expect([r.codigo, r.detalhes!.nova_proposta_id]).toEqual(["mudou_desde_a_previa", null]);
    expect([await situacao(c.id), await itens(c.id), await anotacoes()]).toEqual(["vencida", ["pulado/mudou_desde_a_previa"], 0]);
  });

  it("o módulo desligado enquanto a prévia é montada não recebe proposta nova", async () => {
    const quem = await propondo(e);
    aoConferir(() => ligar(false));
    expect((await recusa(pedir(admin, quem, "memoria.anotar", ANOTACAO))).codigo).toBe("empresa_desligada");
  });

  it("depois de conferir um item em dúvida e depois de desfazer, a tarefa não espera medição que não vem", async () => {
    const quem = await propondo(e);
    const { id } = await pedir(admin, quem, "negocios.tarefa", await tarefaNos(1));
    await decidir(admin, e.org, id, gerente);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where id = $1", [quem.execucaoId]);
    const caiu = vi.spyOn(negociosTarefa, "localizar").mockRejectedValue(new Error("conexão perdida"));
    await aplicar(id);
    caiu.mockRestore();
    vi.mocked(agendarAvaliacoes).mockRejectedValueOnce(new Error("fora do ar"));
    await emDuvida(id);
    await resolverIncertos(admin, pool, "r");
    expect([await pendente(id), await situacaoDaTarefa(quem.tarefaId)]).toEqual([null, "concluida"]);

    const dois = await cena();
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where tarefa_id = $1", [dois.tarefaId]);
    await aplicar(dois.id);
    await reverterProposta(admin, pool, alvo(dois.id), gerente);
    // A medição já marcada é cancelada no dia dela.
    expect([await situacao(dois.id), await pendente(dois.id), await situacaoDaTarefa(dois.tarefaId)]).toEqual(["revertida", null, "acompanhando"]);
  });
});

describe("a tela lê nomes, não ids", () => {
  it("dá o nome do que aparece no antes e no depois, e cala o contato pessoal e o de outra empresa", async () => {
    await pool.query("update auth.users set raw_user_meta_data = '{\"full_name\": \"Bia Fictícia\"}' where id = $1", [gerente.userId]);
    const [comum, reservada] = [await pessoa(e.org), await pessoa(e.org)];
    const outra = await abrirEmpresa();
    const deFora = await pessoa(outra.org);
    const { id } = await pedir(admin, await propondo(e), "negocios.tarefa", { negocio_ids: [comum.negocio, reservada.negocio], titulo: "Ligar", responsavel_id: gerente.userId });
    await semTrava(
      "update public.trabalhadores_itens set depois = depois || jsonb_build_object('contatos', $2::jsonb) where proposta_id = $1",
      [id, JSON.stringify([comum.contato, reservada.contato, deFora.contato])],
    );
    await semTrava("update public.contacts set is_personal = true where id = $1", [reservada.contato]);
    const etapa = await valor<string>("select stage_id from public.crm_leads where id = $1", [comum.negocio]);
    // O adaptador devolve uma função como um valor só; esta devolve linhas.
    const comLinhas = new Proxy(admin, {
      get: (alvo, nome) =>
        nome === "rpc"
          ? async (_f: string, v: { p_org: string; p_ids: string[] }) =>
              ({ data: await linhas("select * from public.fn_nomes_dos_membros($1, $2)", [v.p_org, v.p_ids]), error: null })
          : (Reflect.get(alvo, nome) as unknown),
    });
    const tela = await detalharLinha(comLinhas, pool, e.org, id, gerente);
    expect(tela.nomes).toMatchObject({ [etapa]: "Etapa", [gerente.userId]: "Bia Fictícia", [comum.contato]: "Contato fictício" });
    for (const fora of [reservada.contato, deFora.contato]) expect(tela.nomes).not.toHaveProperty(fora);
    expect(tela.itens.map((i) => i.alvo_rotulo)).toEqual(["Negócio fictício", null]);
  });
});

describe("os nomes do que um retorno cita por dentro", () => {
  it("etapa, funil, modelo do canal, resposta pronta, tipo de agendamento e próximo retorno; o que é de outra empresa fica sem nome", async () => {
    const outra = await abrirEmpresa();
    const [cliente, deFora] = [await pessoa(e.org), await pessoa(outra.org)];
    const novo = (sql: string, valores: unknown[]) => valor<string>(`${sql} returning id`, valores);
    const doCanal = (org: string, canal: string, nome: string) =>
      novo(
        `insert into public.meta_templates (organization_id, waba_id, name, language, status, contract_hash, channel_session_id, components)
         values ($1, 'w', $3, 'pt_BR', 'APPROVED', 'x', $2, '[{"type":"BODY","text":"Fictício"}]')`, [org, canal, nome]);
    const [etapa, funil] = Object.values((await linhas<{ s: string; p: string }>("select stage_id as s, pipeline_id as p from public.crm_leads where id = $1", [cliente.negocio]))[0]!);
    const citados = {
      [etapa!]: "Etapa",
      [funil!]: "Funil",
      [await doCanal(e.org, cliente.canal, "lembrete_ficticio")]: "lembrete_ficticio",
      [await novo("insert into public.message_templates (organization_id, title, body) values ($1, 'Resposta fictícia', 'Oi')", [e.org])]: "Resposta fictícia",
      [await novo("insert into public.calendar_event_types (organization_id, name, slug) values ($1, 'Visita fictícia', 'visita-ficticia')", [e.org])]: "Visita fictícia",
      [await novo("insert into public.followup_flow_pointers (organization_id, name) values ($1, 'Próximo fictício')", [e.org])]: "Próximo fictício",
    };
    const alheio = await doCanal(outra.org, deFora.canal, "de_outra_empresa");
    const { id } = await pedir(admin, await propondo(e), "retorno.fluxo", { nome: "Com citações", escada: { mensagens: [{ texto: "Oi!" }] } });
    await semTrava(
      `update public.trabalhadores_itens
          set depois = jsonb_set(jsonb_set(depois, '{grafo,nodes,0,config}', $2::jsonb), '{gatilho}', $3::jsonb) where proposta_id = $1`,
      [id, JSON.stringify({ citados: Object.keys(citados).slice(0, 4), alheio }), JSON.stringify({ kind: "manual", params: Object.keys(citados).slice(4) })],
    );
    const { nomes } = await detalharLinha(admin, pool, e.org, id, gerente);
    expect(nomes).toEqual(citados);
  });
});

describe("montar a empresa do zero", () => {
  const COMPLETA = {
    ...PLANTAS.clinica,
    jornadas: [{ jornada: { timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "12:00" }] } }],
    agente: { ...PLANTAS.clinica.agente, capacidades: capacidadesPadraoDoOnboarding().slice(0, 2) },
  };
  it.each([...Object.entries(PLANTAS), ["com agenda e ferramentas", COMPLETA] as const])("%s: item por item, com recibo, e a queda no meio não duplica", async (_nome, planta) => {
    await pool.query(
      `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
       values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now())`,
      [e.org],
    );
    const { id } = await pedir(admin, await propondo(e), "operacao.montar", planta);
    await decidir(admin, e.org, id, dono);
    const real = operacaoMontar.aplicar;
    let n = 0;
    const cai = vi.spyOn(operacaoMontar, "aplicar").mockImplementation(async (...args) => {
      const recibo = await real(...args);
      if ((n += 1) === 2) throw new Error("conexão perdida");
      return recibo;
    });
    const cego = vi.spyOn(operacaoMontar, "localizar").mockRejectedValue(new Error("conexão perdida"));
    await aplicar(id);
    cai.mockRestore();
    cego.mockRestore();
    await aplicar(id);
    await emDuvida(id);
    await resolverIncertos(admin, pool, "r");
    await aplicar(id);

    const tipos = "tipos_de_agendamento" in planta ? planta.tipos_de_agendamento.length : 0;
    const gravados = await linhas<{ alvo_tipo: string; situacao: string; recibo: { alvo_id: string } | null }>(
      "select alvo_tipo, situacao, recibo from public.trabalhadores_itens where proposta_id = $1 order by ordem", [id],
    );
    expect(gravados.map((i) => i.alvo_tipo)).toEqual([
      "funil", ...Array(tipos).fill("tipo_de_agendamento"), ...("jornadas" in planta ? ["jornada"] : []), "fluxo_de_retorno", "agente",
    ]);
    expect(gravados.filter((i) => i.situacao !== "aplicado" || !i.recibo?.alvo_id)).toEqual([]);
    expect(await situacao(id)).toBe("aplicada");
    const tela = await detalharLinha(admin, pool, e.org, id, dono);
    expect(tela.itens.map((i) => i.feito)).toEqual(gravados.map((i) => ({ tipo: i.alvo_tipo, id: i.recibo!.alvo_id, funil_id: null })));
    // O que a planta pediu está em cada item, e nada disso a tela trata como padrão do sistema.
    expect(tela.itens[0]!.pedidos).toEqual(expect.arrayContaining(["nome", "etapas.0.name"]));
    expect(tela.itens.flatMap((i) => completarItem(i).padrao?.filter((c) => i.pedidos!.includes(c)) ?? [])).toEqual([]);

    const [feito] = await linhas(
      `select (select count(*)::int from public.crm_pipelines where organization_id = $1 and name = $2) as funis,
              (select count(*)::int from public.crm_stages s join public.crm_pipelines f on f.id = s.pipeline_id where f.organization_id = $1 and f.name = $2) as etapas,
              (select count(*)::int from public.calendar_event_types where organization_id = $1 and not is_active) as tipos,
              (select count(*)::int from public.followup_flow_pointers where organization_id = $1 and status = 'active' and trigger_config ->> 'kind' = 'manual') as retornos,
              (select count(*)::int from public.ai_agents where organization_id = $1 and paused_at is not null and published_version_id is null) as agentes,
              (select count(*)::int from public.ai_agent_versions where organization_id = $1 and status = 'draft' and channel_session_id is null) as rascunhos,
              (select count(*)::int from public.messages where organization_id = $1) as mensagens,
              (select count(*)::int from public.followup_enrollments where organization_id = $1) as inscricoes`,
      [e.org, planta.funil!.nome],
    );
    expect(feito).toEqual({ funis: 1, etapas: planta.funil!.etapas!.length, tipos, retornos: 1, agentes: 1, rascunhos: 1, mensagens: 0, inscricoes: 0 });
    if (planta === COMPLETA) {
      expect(await valor("select tool_ids from public.ai_agent_versions where organization_id = $1", [e.org])).toEqual(COMPLETA.agente.capacidades);
    }
  });
});

describe("permissão dada na tarefa", () => {
  const mandato = (extra = {}) => ({ operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: "2099-01-01T00:00:00Z", ...extra });
  it("aprova sozinha o que cabe inteiro; o que passa do limite espera a pessoa", async () => {
    const quem = await propondo(e, { mandato: mandato(), autonomia: 4 });
    expect((await pedir(admin, quem, "negocios.tarefa", await tarefaNos(3))).situacao).toBe("aprovada");
    expect((await pedir(admin, quem, "negocios.tarefa", await tarefaNos(3))).situacao).toBe("em_revisao");
    expect((await pedir(admin, quem, "memoria.anotar", ANOTACAO)).situacao).toBe("em_revisao");
  });
  it("mudança no atendimento nunca passa sozinha, mesmo citada na permissão", async () => {
    const quem = await propondo(e, { mandato: mandato({ operacoes: ["memoria.anotar"] }), autonomia: 4 });
    expect((await pedir(admin, quem, "memoria.anotar", ANOTACAO)).situacao).toBe("em_revisao");
  });
});

describe("fila única", () => {
  const melhoria = (tipo: string, texto: string) =>
    valor<string>(
      `insert into public.flywheel_distiller_proposals (organization_id, run_id, dataset, type, target, content, evidence)
       values ($1, $2, 'live', $3, 'memory_hygiene', $4, '{}') returning id`,
      [e.org, randomUUID(), tipo, texto],
    );
  const anotacaoProposta = () =>
    valor<string>("insert into public.org_memory_entries (organization_id, title, body, source, status) values ($1, 'Troca', 'Trocas em sete dias.', 'agent', 'proposed') returning id", [e.org]);

  it("junta as três origens, em páginas, e cada dono decide a sua", async () => {
    const proposta = (await pedir(admin, await propondo(e), "memoria.anotar", ANOTACAO)).id;
    const daIa = await melhoria("org_memory_entry", "Entregas só na cidade fictícia.");
    const doAgente = await anotacaoProposta();
    const primeira = await listarFila(pool, e.org, gerente, { filtro: "pendentes", limite: 2 });
    const segunda = await listarFila(pool, e.org, gerente, { filtro: "pendentes", limite: 2, cursor: primeira.meta.cursor! });
    const todas = [...primeira.data, ...segunda.data];
    expect(new Set(todas.map((l) => l.id))).toEqual(new Set([proposta, daIa, doAgente]));
    expect(segunda.meta.has_more).toBe(false);
    expect(todas.find((l) => l.id === daIa)).toMatchObject({ origem: "melhoria_da_ia", papel_para_aprovar: "admin", posso_decidir: false });

    expect((await recusa(decidir(admin, e.org, daIa, gerente))).codigo).toBe("papel_insuficiente");
    expect((await recusa(decidir(admin, e.org, doAgente, gerente, "pedir_ajuste", { comentario: "x" }))).codigo).toBe("decisao_indisponivel");
    expect(await decidir(admin, e.org, daIa, dono)).toMatchObject({ situacao: "aplicada" });
    expect(await decidir(admin, e.org, doAgente, gerente)).toMatchObject({ situacao: "aplicada" });
    expect(await anotacoes()).toBe(2);
    expect(vi.mocked(audit).mock.calls.map(([a]) => a.action)).toEqual(
      expect.arrayContaining(["ai.flywheel_proposal_applied", "ai.org_memory_entry_updated"]),
    );
    expect((await listarFila(pool, e.org, gerente, { filtro: "pendentes", limite: 9 })).data.map((l) => l.id)).toEqual([proposta]);
    expect((await recusa(decidir(admin, e.org, daIa, dono, "aprovar", { impressao: "x".repeat(64) }))).codigo).toBe("proposta_inexistente");
  });

  it("descartar tira da fila sem aplicar; duas aprovações juntas aplicam uma vez", async () => {
    const fora = await melhoria("org_memory_entry", "Regra que ninguém quis.");
    await decidir(admin, e.org, fora, dono, "rejeitar");
    const dentro = await melhoria("org_memory_entry", "Regra boa.");
    const { impressao } = await detalharLinha(admin, pool, e.org, dentro, dono);
    const r = await Promise.allSettled([1, 2].map(() => decidir(admin, e.org, dentro, dono, "aprovar", { impressao })));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await anotacoes()).toBe(1);
    expect((await listarFila(pool, e.org, dono, { filtro: "pendentes", limite: 9 })).data).toEqual([]);
  });

  it("a tela do agente e a fila aprovando juntas aplicam uma vez, e a descartada não volta por nenhuma", async () => {
    const telaDoAgente = (id: string) =>
      comTravaDaMelhoria(pool, id, () => applyProposal(admin, { orgId: e.org, agentId: randomUUID(), proposalId: id, userId: dono.userId }));
    for (let i = 0; i < 3; i += 1) {
      const id = await melhoria("org_memory_entry", `Regra ${i}.`);
      const { impressao } = await detalharLinha(admin, pool, e.org, id, dono);
      const [tela, fila] = await Promise.all([
        telaDoAgente(id).then((x) => x.ok),
        decidir(admin, e.org, id, dono, "aprovar", { impressao }).then(() => true, () => false),
      ]);
      expect([tela, fila].filter(Boolean)).toHaveLength(1);
      expect(await anotacoes()).toBe(i + 1);
    }
    const fora = await melhoria("org_memory_entry", "Regra que ninguém quis.");
    await decidir(admin, e.org, fora, dono, "rejeitar");
    expect(await telaDoAgente(fora)).toMatchObject({ ok: false, code: "proposal_discarded" });
    expect(await anotacoes()).toBe(3);
    expect(auditadas()).toContain("trabalhadores.proposal_decided");
  });

  it("melhoria de instrução pede um agente só", async () => {
    const a = await agenteNoAr(e.org, dono.userId);
    const b = await agenteNoAr(e.org, dono.userId, undefined, "Vendas");
    const id = await melhoria("playbook_bullet", "Confirme o nome antes de encerrar.");
    expect((await recusa(decidir(admin, e.org, id, dono))).codigo).toBe("agente_a_escolher");
    await decidir(admin, e.org, id, dono, "aprovar", { excluidos: [b.agente] });
    expect((await publicada(a.agente)).system_prompt).toContain("Confirme o nome");
    expect((await publicada(b.agente)).id).toBe(b.versao);
  });
});

describe("o que o cliente vai receber, antes de aprovar", () => {
  const no = (id: string, type: string, config: Record<string, unknown>) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
  /** Um texto fixo, um dia de espera e um modelo pronto da equipe. */
  async function inscricao(numeros: Array<{ nome: string; telefone: string | null }> = [{ nome: "Loja Centro", telefone: "+5511900000001" }], citar: Record<string, unknown> | null = null) {
    const modelo = await valor<string>(
      "insert into public.message_templates (organization_id, title, body) values ($1, 'Lembrete', 'Seu orçamento vale até sexta.') returning id", [e.org],
    );
    const passos = [no("i", "trigger", {}), no("a", "action", { mode: "text", body: "Oi! Ainda faz sentido?" }),
      no("e", "wait", { mode: "fixed", duration_ms: 86_400_000 }), no("b", "action", citar ?? { mode: "template", template_id: modelo }), no("f", "end", { outcome: "exhausted" })];
    const grafo = {
      nodes: passos,
      edges: passos.slice(1).map((p, n) => ({ id: `l${n}`, source: passos[n]!.id, target: p.id, priority: 0, condition: { type: "always" } })),
    };
    const quem = await propondo(e);
    const nova = await pedir(admin, quem, "retorno.fluxo", { nome: "Retomar", grafo });
    await decidir(admin, e.org, nova.id, gerente);
    await aplicar(nova.id);
    const fluxo = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1", [e.org]);
    const clientes: Array<Awaited<ReturnType<typeof pessoa>>> = [];
    for (const n of numeros) {
      const cliente = await pessoa(e.org);
      await pool.query("update public.channel_sessions set status = 'WORKING', display_name = $2, phone_number = $3 where id = $1", [cliente.canal, n.nome, n.telefone]);
      clientes.push(cliente);
    }
    const { id } = await pedir(admin, quem, "negocios.inscrever", { negocio_ids: clientes.map((c) => c.negocio), fluxo_id: fluxo });
    return { id, fluxo, modelo, clientes };
  }
  const inscritos = () => valor<number>("select count(*)::int from public.followup_enrollments where organization_id = $1", [e.org]);
  const naTela = async (id: string) => (await detalharLinha(admin, pool, e.org, id, gerente)).sequencia!;

  it("a proposta traz o desenho da versão que vai rodar, o texto do modelo e cada número de saída", async () => {
    const { id, fluxo, clientes } = await inscricao([{ nome: "Loja Centro", telefone: "+5511900000001" }, { nome: "Loja Norte", telefone: "+5511900000002" }]);
    const s = await naTela(id);
    expect(s).toMatchObject({ fluxo_id: fluxo, estado_dos_modelos: "iguais", apresentacao: null });
    expect(JSON.stringify(s.grafo)).toContain("Oi! Ainda faz sentido?");
    expect(s.modelos).toEqual({
      b: { tipo: "pronto", saidas: [{ canais: clientes.map((c) => c.canal), texto: "Seu orçamento vale até sexta.", arquivos: [], recusa: null, usa_cadastro: false }] },
    });
    expect(s.numeros).toEqual([
      { id: clientes[0]!.canal, nome: "Loja Centro", telefone: "+5511900000001", conectado: true, so_modelo_apos_24h: false, mudou: false },
      { id: clientes[1]!.canal, nome: "Loja Norte", telefone: "+5511900000002", conectado: true, so_modelo_apos_24h: false, mudou: false },
    ]);
    // O texto não é copiado para a proposta: ele vem da versão, que não muda.
    const gravado = await valor<string>(
      "select concat(p.conteudo, p.base, p.efeitos, (select string_agg(concat(i.antes, i.depois), '') from public.trabalhadores_itens i where i.proposta_id = p.id)) from public.trabalhadores_propostas p where p.id = $1", [id],
    );
    expect(gravado).toContain(fluxo);
    expect(gravado).not.toMatch(/Ainda faz sentido|vale até sexta/);
    // Nada mudou: aprovar inscreve os dois.
    await decidir(admin, e.org, id, gerente);
    expect(await aplicar(id)).toMatchObject({ situacao: "aplicada", aplicados: 2 });
  });

  it("proposta com o texto apagado e proposta de outro tipo não trazem as mensagens", async () => {
    const { id } = await inscricao();
    await semTrava("update public.trabalhadores_propostas set redigido_em = now() where id = $1", [id]);
    expect((await detalharLinha(admin, pool, e.org, id, gerente)).sequencia).toBeNull();
    const outra = await pedir(admin, await propondo(e), "negocios.tarefa", await tarefaNos(1));
    expect((await detalharLinha(admin, pool, e.org, outra.id, gerente)).sequencia).toBeNull();
  });

  it("sequência trocada depois: a tela segue com o texto da proposta, e aprovar não coloca ninguém", async () => {
    const { id, fluxo } = await inscricao();
    const troca = await pedir(admin, await propondo(e), "retorno.fluxo", { fluxo_id: fluxo, nome: "Retomar", escada: { mensagens: [{ texto: "Outro texto" }] } });
    await decidir(admin, e.org, troca.id, gerente);
    await aplicar(troca.id);
    expect(JSON.stringify((await naTela(id)).grafo)).not.toContain("Outro texto");
    await decidir(admin, e.org, id, gerente);
    expect((await recusa(aplicar(id))).codigo).toBe("mudou_desde_a_previa");
    expect(await inscritos()).toBe(0);
  });

  it.each([
    ["trocado", "update public.message_templates set body = 'Última chance!' where id = $1"],
    ["apagado", "delete from public.message_templates where id = $1"],
  ])("modelo %s depois, com a mesma versão: o texto novo não passa por aprovado", async (_caso, sql) => {
    const { id, modelo } = await inscricao();
    await pool.query(sql, [modelo]);
    expect(await naTela(id)).toMatchObject({ modelos: {}, estado_dos_modelos: "mudaram" });
    await decidir(admin, e.org, id, gerente);
    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((r.detalhes!.diferencas as Array<{ codigo: string }>).map((d) => d.codigo)).toEqual(["modelos_de_mensagem"]);
    expect(await inscritos()).toBe(0);
  });

  it.each([
    ["ganhou outro telefone", "phone_number = '+5511900000099'"],
    ["caiu", "status = 'SCAN_QR_CODE'"],
    ["foi arquivado", "archived_at = now()"],
  ])("número que %s depois: a tela avisa e só quem sairia por ele fica de fora", async (_caso, mudanca) => {
    const { id, clientes } = await inscricao([{ nome: "Loja Centro", telefone: "+5511900000001" }, { nome: "Loja Norte", telefone: "+5511900000002" }]);
    await pool.query(`update public.channel_sessions set ${mudanca} where id = $1`, [clientes[0]!.canal]);
    expect((await naTela(id)).numeros.map((n) => n.mudou)).toEqual([true, false]);
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    expect(await itens(id)).toEqual(["recusado/mudou_desde_a_previa", "aplicado"]);
    expect(await linhas("select contact_id from public.followup_enrollments where organization_id = $1", [e.org])).toEqual([{ contact_id: clientes[1]!.contato }]);
  });

  it("número que já estava desconectado na proposta foi mostrado assim, e não barra", async () => {
    const cliente = await pessoa(e.org);
    const { fluxo } = await inscricao();
    const { id } = await pedir(admin, await propondo(e), "negocios.inscrever", { negocio_ids: [cliente.negocio], fluxo_id: fluxo });
    expect((await naTela(id)).numeros).toEqual([{ id: cliente.canal, nome: null, telefone: null, conectado: false, so_modelo_apos_24h: false, mudou: false }]);
    await decidir(admin, e.org, id, gerente);
    expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
  });

  const CORPO = [{ type: "BODY", text: "Olá {{1}}, tudo certo?", example: { body_text: [["Maria"]] } }];
  /** A definição de um modelo aprovado: a de um número, ou a da conta oficial quando `canal` é nulo. */
  const definir = (canal: string | null, conta: string, components: unknown, status = "APPROVED") =>
    valor<string>(
      `insert into public.meta_templates (organization_id, waba_id, name, language, status, components, contract_hash, channel_session_id)
       values ($1, $2, 'retomada', 'pt_BR', $3, $4, 'x', $5) returning id`,
      [e.org, conta, status, JSON.stringify(components), canal],
    );
  const citando = (template_id: string, mais: Record<string, unknown> = { template_values: { "1": { kind: "contact_name" } } }) => ({ mode: "template", template_id, ...mais });
  /** Um lote que cita um modelo aprovado: `preparar` define o modelo em cada número antes de a proposta nascer. */
  async function comAprovado(quantos: number, preparar: (canais: string[]) => Promise<unknown>, mais?: Record<string, unknown>) {
    // O passo aponta uma linha de outra conta com o mesmo nome: quem vale é a do número.
    const citada = await definir(null, "conta-0", [{ type: "BODY", text: "De outra conta." }]);
    const base = await inscricao(Array.from({ length: quantos }, (_, n) => ({ nome: `Loja ${n + 1}`, telefone: null })), citando(citada, mais));
    await preparar(base.clientes.map((c) => c.canal));
    const nova = await pedir(admin, await propondo(e), "negocios.inscrever", { negocio_ids: base.clientes.map((c) => c.negocio), fluxo_id: base.fluxo });
    return { ...base, id: nova.id };
  }
  const saidasDe = async (id: string) => (await naTela(id)).modelos.b!.saidas.map((x) => [x.canais.length, x.texto, x.recusa]);

  it("mesmo modelo em dois números: cada um com o texto e a situação da definição DELE", async () => {
    const { id, clientes } = await comAprovado(3, async ([um, dois]) => {
      await definir(um!, "conta-1", CORPO);
      await definir(dois!, "conta-2", [{ type: "BODY", text: "Oi {{1}}, aqui é do Norte." }], "PAUSED");
    });
    expect((await naTela(id)).modelos.b!.saidas).toEqual([
      { canais: [clientes[0]!.canal], texto: "Olá {{1}}, tudo certo?", arquivos: [], recusa: null, usa_cadastro: true },
      { canais: [clientes[1]!.canal], texto: "Oi {{1}}, aqui é do Norte.", arquivos: [], recusa: "nao_liberado", usa_cadastro: true },
      // Número de QR: o modelo é de outros, e por ele não sai.
      { canais: [clientes[2]!.canal], texto: "", arquivos: [], recusa: "fora_do_numero", usa_cadastro: false },
    ]);
  });

  it("número oficial usa a definição da conta dele, e não a de outra", async () => {
    const { id } = await comAprovado(1, async ([canal]) => {
      await pool.query("update public.channel_sessions set provider = 'meta_cloud', meta_phone_number_id = 'numero-ficticio', meta_waba_id = 'conta-2' where id = $1", [canal]);
      await definir(null, "conta-1", CORPO);
      await definir(null, "conta-2", [{ type: "BODY", text: "Texto da conta certa." }]);
    });
    expect(await saidasDe(id)).toEqual([[1, "Texto da conta certa.", null]]);
  });

  it.each<[string, unknown, Record<string, unknown>, string]>([
    ["cabeçalho de imagem", [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Veja." }], {}, "pede_arquivo_ou_link"],
    ["variável sem origem", CORPO, {}, "variavel_sem_origem"],
  ])("%s: a tela diz que não sai, como o motor", async (_caso, components, mais, recusa) => {
    const { id } = await comAprovado(1, ([canal]) => definir(canal!, "conta-1", components), mais);
    expect((await saidasDe(id)).map((x) => x[2])).toEqual([recusa]);
  });

  it("exemplo do modelo e definição de número fora do lote não mudam o que foi lido", async () => {
    const { id } = await comAprovado(1, ([canal]) => definir(canal!, "conta-1", CORPO));
    await pool.query("update public.meta_templates set components = $2 where organization_id = $1 and waba_id = 'conta-1'", [e.org, JSON.stringify([{ type: "BODY", text: "Olá {{1}}, tudo certo?", example: { body_text: [["João"]] } }])]);
    await definir((await pessoa(e.org)).canal, "conta-9", [{ type: "BODY", text: "De outro número." }]);
    expect((await naTela(id)).estado_dos_modelos).toBe("iguais");
    await decidir(admin, e.org, id, gerente);
    expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
  });

  const comBotao = (botao: Record<string, unknown>) => [{ type: "BODY", text: "Veja." }, { type: "BUTTONS", buttons: [botao] }];
  const emCartao = (botao: Record<string, unknown>) => [{ type: "BODY", text: "Ofertas" }, { type: "CAROUSEL", cards: [{ components: comBotao(botao) }] }];
  const site = (url: string, exemplo = "a") => ({ type: "URL", text: "Abrir", url, example: [exemplo] });
  it.each<[string, unknown, unknown, string | null]>([
    ["endereço", comBotao(site("https://exemplo.com/a")), comBotao(site("https://exemplo.com/b")), "[Abrir] https://exemplo.com/a"],
    ["telefone", comBotao({ type: "PHONE_NUMBER", text: "Ligar", phone_number: "+5511900000001" }), comBotao({ type: "PHONE_NUMBER", text: "Ligar", phone_number: "+5511900000002" }), "[Ligar] +5511900000001"],
    ["endereço dentro de um cartão", emCartao(site("https://exemplo.com/a")), emCartao(site("https://exemplo.com/b")), "[Abrir] https://exemplo.com/a"],
    ["formulário, que a tela não escreve", comBotao({ type: "FLOW", text: "Abrir", flow_id: "1" }), comBotao({ type: "FLOW", text: "Abrir", flow_id: "2" }), null],
  ])("botão com outro destino (%s): a tela diz que o modelo mudou, e ninguém entra", async (_caso, antes, depois, escrito) => {
    const { id } = await comAprovado(1, ([canal]) => definir(canal!, "conta-1", antes), {});
    if (escrito) expect((await saidasDe(id))[0]![1]).toContain(escrito);
    await pool.query("update public.meta_templates set components = $2 where organization_id = $1 and waba_id = 'conta-1'", [e.org, JSON.stringify(depois)]);
    expect((await naTela(id)).estado_dos_modelos).toBe("mudaram");
    await decidir(admin, e.org, id, gerente);
    expect((await recusa(aplicar(id))).codigo).toBe("mudou_desde_a_previa");
    expect(await inscritos()).toBe(0);
  });

  it("só o exemplo do botão mudou, também dentro de um cartão: continua o mesmo modelo", async () => {
    const com = (exemplo: string) => [...comBotao(site("https://exemplo.com/a", exemplo)), ...emCartao(site("https://exemplo.com/a", exemplo)).slice(1)];
    const { id } = await comAprovado(1, ([canal]) => definir(canal!, "conta-1", com("a")), {});
    await pool.query("update public.meta_templates set components = $2 where organization_id = $1 and waba_id = 'conta-1'", [e.org, JSON.stringify(com("b"))]);
    expect((await naTela(id)).estado_dos_modelos).toBe("iguais");
  });

  /** Algo muda no meio do lote: entre a conferência de um item e a gravação dele. */
  const aoInscrever = (antes: (n: number) => Promise<unknown>) => {
    const original = negociosInscrever.aplicar;
    let n = 0;
    return vi.spyOn(negociosInscrever, "aplicar").mockImplementation(async (...args) => {
      await antes(n++);
      return original(...args);
    });
  };

  it("modelo mudado com o lote em andamento: quem ainda não entrou fica de fora", async () => {
    const { id, modelo } = await inscricao([{ nome: "Loja Centro", telefone: null }, { nome: "Loja Norte", telefone: null }]);
    const espia = aoInscrever(() => pool.query("update public.message_templates set body = 'Última chance!' where id = $1", [modelo]));
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    espia.mockRestore();
    expect(await itens(id)).toEqual(["aplicado", "recusado/mudou_desde_a_previa"]);
    expect(await inscritos()).toBe(1);
  });

  it("outra versão publicada entre a conferência e a gravação: o cliente não entra no texto que ninguém leu", async () => {
    const { id, fluxo } = await inscricao();
    const espia = aoInscrever(() =>
      pool.query(
        `with nova as (insert into public.followup_flow_versions (organization_id, pointer_id, graph)
           select organization_id, pointer_id, graph from public.followup_flow_versions where pointer_id = $1 limit 1 returning id)
         update public.followup_flow_pointers set active_version_id = (select id from nova) where id = $1`,
        [fluxo],
      ));
    await decidir(admin, e.org, id, gerente);
    await aplicar(id);
    espia.mockRestore();
    expect(await itens(id)).toEqual(["recusado/mudou_desde_a_previa"]);
    expect(await inscritos()).toBe(0);
  });

  it("telefone que faltava e apareceu depois não é troca de número", async () => {
    const { id, clientes } = await inscricao([{ nome: "Loja Centro", telefone: null }]);
    await pool.query("update public.channel_sessions set phone_number = '+5511900000001' where id = $1", [clientes[0]!.canal]);
    expect((await naTela(id)).numeros[0]!.mudou).toBe(false);
    await decidir(admin, e.org, id, gerente);
    expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
  });

  it("proposta de antes do registro dos modelos: a tela não diz que mudou, e aprovar refaz com o texto", async () => {
    const { id } = await inscricao();
    await semTrava("update public.trabalhadores_propostas set base = base - 'modelos_de_mensagem' where id = $1", [id]);
    await semTrava("update public.trabalhadores_propostas set impressao = $2 where id = $1", [id, impressaoAtual((await lerProposta(admin, e.org, id))!)]);
    expect(await naTela(id)).toMatchObject({ modelos: {}, estado_dos_modelos: "sem_registro" });
    await decidir(admin, e.org, id, gerente);
    const r = await recusa(aplicar(id));
    expect(r.codigo).toBe("mudou_desde_a_previa");
    expect((await naTela(r.detalhes!.nova_proposta_id as string)).estado_dos_modelos).toBe("iguais");
  });

  it("a tela sabe que o número é oficial, e não qual é o provedor", async () => {
    const { id } = await comAprovado(1, ([canal]) =>
      pool.query("update public.channel_sessions set provider = 'meta_cloud', meta_phone_number_id = 'numero-ficticio-2', meta_waba_id = 'conta-0' where id = $1", [canal]), {});
    const { numeros } = await naTela(id);
    expect(numeros).toMatchObject([{ so_modelo_apos_24h: true }]);
    expect(JSON.stringify(numeros)).not.toContain("meta_cloud");
  });

  describe("cliente que troca de número", () => {
    const DOIS = [{ nome: "Loja Centro", telefone: null }, { nome: "Loja Norte", telefone: null }];
    const semConversa = (conversa: string) => pool.query("delete from public.conversations where id = $1", [conversa]);
    const arquivar = (quando: string) => pool.query(`update public.channel_sessions set archived_at = ${quando} where organization_id = $1`, [e.org]);
    const propor = async (fluxo: string, negocio_ids: string[]) => (await pedir(admin, await propondo(e), "negocios.inscrever", { negocio_ids, fluxo_id: fluxo })).id;

    it("escreveu por um número que não estava na proposta: só ele fica de fora", async () => {
      const { id, clientes: [um] } = await inscricao(DOIS);
      const outro = await pessoa(e.org);
      await pool.query("insert into public.conversations (organization_id, contact_id, channel_session_id, last_inbound_at) values ($1, $2, $3, now())", [e.org, um!.contato, outro.canal]);
      await decidir(admin, e.org, id, gerente);
      expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
      expect(await itens(id)).toEqual(["pulado/respondeu", "aplicado"]);
    });

    const saiPor = (contato: string) => valor<string>(
      "select c.channel_session_id from public.followup_enrollments f join public.conversations c on c.id = f.conversation_id where f.contact_id = $1", [contato],
    );
    /** Um cliente sem conversa; depois da prévia, outro número vira o padrão da empresa. */
    async function padraoMudou() {
      const { fluxo, clientes: [um, dois] } = await inscricao(DOIS);
      await semConversa(um!.conversa);
      await pool.query("update public.channel_sessions set created_at = now() - interval '2 days' where id = $1", [um!.canal]);
      const id = await propor(fluxo, [um!.negocio, dois!.negocio]);
      expect((await naTela(id)).numeros.map((n) => n.id)).toEqual([um!.canal, dois!.canal]);
      const novo = await pessoa(e.org);
      await pool.query("update public.channel_sessions set status = 'WORKING', created_at = now() - interval '3 days' where id = $1", [novo.canal]);
      return { id, um: um! };
    }

    it("sem conversa, e o número padrão da empresa mudou: recebe pelo número que a tela mostrou", async () => {
      const { id, um } = await padraoMudou();
      await decidir(admin, e.org, id, gerente);
      expect(await aplicar(id)).toMatchObject({ aplicados: 2 });
      expect(await itens(id)).toEqual(["aplicado", "aplicado"]);
      expect(await saiPor(um.contato)).toBe(um.canal);
    });

    it.each([["caiu", "status = 'STOPPED'"], ["foi arquivado", "archived_at = now()"]])(
      "sem conversa, e o número que a tela mostrou %s: fica de fora, mesmo com outro no ar", async (_caso, mudanca) => {
        const { id, um } = await padraoMudou();
        await pool.query(`update public.channel_sessions set ${mudanca} where id = $1`, [um.canal]);
        await decidir(admin, e.org, id, gerente);
        expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
        expect(await itens(id)).toEqual(["recusado/mudou_desde_a_previa", "aplicado"]);
      },
    );

    it.each([
      ["a última mensagem decide", "now() - interval '30 days'", "now() - interval '1 day'", "now() - interval '40 days'"],
      ["sem mensagem, a conversa mais nova decide", "null", "null", "now()"],
    ])("nunca escreveu e tem várias conversas, %s: sai pelo número atual, e não pelo arquivado", async (_caso, msgVelha, msgNova, criadaNova) => {
      const { fluxo, clientes: [um] } = await inscricao();
      await semConversa(um!.conversa);
      const grupo = await pessoa(e.org);
      // O arquivado tem o menor identificador: por ele, a ordem errada passaria na frente.
      const [velho, atual] = [um!.canal, (await pessoa(e.org)).canal].sort();
      const conversa = (canal: string, mensagem: string, criada: string, deGrupo = false) => pool.query(
        `insert into public.conversations (organization_id, contact_id, channel_session_id, last_message_at, created_at, is_group) values ($1, $2, $3, ${mensagem}, ${criada}, $4)`,
        [e.org, um!.contato, canal, deGrupo],
      );
      await conversa(velho!, msgVelha, "now() - interval '35 days'");
      await conversa(atual!, msgNova, criadaNova);
      await conversa(grupo.canal, "now()", "now()", true);
      await pool.query("update public.channel_sessions set archived_at = now() where id = $1", [velho]);
      const id = await propor(fluxo, [um!.negocio]);
      expect((await naTela(id)).numeros.map((n) => n.id)).toEqual([atual]);
      await decidir(admin, e.org, id, gerente);
      expect(await aplicar(id)).toMatchObject({ aplicados: 1 });
      expect(await saiPor(um!.contato)).toBe(atual);
    });

    it.each([
      ["conectado depois", "null", "mudou_desde_a_previa"],
      ["que continua faltando", "now()", "service_channel_not_found"],
    ])("sem número na prévia, %s: ninguém entra por um número que não foi lido", async (_caso, depois, motivo) => {
      const { fluxo, clientes: [um] } = await inscricao();
      await semConversa(um!.conversa);
      await arquivar("now()");
      const id = await propor(fluxo, [um!.negocio]);
      expect(await valor<string | null>("select depois ->> 'canal_id' from public.trabalhadores_itens where proposta_id = $1", [id])).toBeNull();
      await arquivar(depois);
      await decidir(admin, e.org, id, gerente);
      await aplicar(id);
      expect(await itens(id)).toEqual([`recusado/${motivo}`]);
      expect(await inscritos()).toBe(0);
    });

    it("um trocou de número, e o modelo mudou no número que ficou: a proposta inteira é refeita", async () => {
      const { id, modelo, clientes: [um] } = await inscricao(DOIS);
      const outro = await pessoa(e.org);
      await pool.query("insert into public.conversations (organization_id, contact_id, channel_session_id, last_inbound_at) values ($1, $2, $3, now())", [e.org, um!.contato, outro.canal]);
      await pool.query("update public.message_templates set body = 'Última chance!' where id = $1", [modelo]);
      await decidir(admin, e.org, id, gerente);
      expect((await recusa(aplicar(id))).codigo).toBe("mudou_desde_a_previa");
      expect(await inscritos()).toBe(0);
    });
  });

  it("a apresentação da empresa vem quando está configurada", async () => {
    const { id } = await inscricao();
    const versao = await valor<string>("insert into public.disclosure_template_versions (organization_id, body) values ($1, 'Sou a assistente virtual.') returning id", [e.org]);
    await pool.query("insert into public.disclosure_template_pointers (organization_id, version_id) values ($1, $2)", [e.org, versao]);
    expect((await naTela(id)).apresentacao).toBe("Sou a assistente virtual.");
  });
});
