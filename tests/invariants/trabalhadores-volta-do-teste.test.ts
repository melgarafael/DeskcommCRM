import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { avancarEnsaios, criarEnsaio, type MotorDoEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { SERVICOS } from "@/lib/trabalhadores/ferramentas/ligacao";
import type { CtxDoTrabalhador } from "@/lib/trabalhadores/ferramentas/servicos";
import { proporMudanca, type QuemPropoe } from "@/lib/trabalhadores/propostas/criar";

import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, decidir, pedir, pessoaDe, propondo, versaoDoAgente } from "../support/propostas-pg";
import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, execucoes, instalar, linhas, mudar, perguntar, pool, reivindicar, reivindicarSempre, sinal, tarefa as estado, valor, varrer,
  type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** O trabalhador pede um teste, para, e a tarefa volta sozinha com o resultado. Postgres real; quem responde pela IA é um dublê. Só dados fictícios. */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/ai/modelos-do-plano/regra", async (original) => ({ ...(await original<object>()), versaoForaDoPlano: vi.fn(async () => false) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);

const admin = bancoDasOperacoes(pool);
let e: Empresa;
let dono: { userId: string; role: "admin" };
let a: Awaited<ReturnType<typeof agenteNoAr>>;

beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  await limpar();
  e = await abrirEmpresa();
  dono = (await pessoaDe(e.org, "admin")) as typeof dono;
  a = await agenteNoAr(e.org, dono.userId);
});
afterAll(async () => {
  await limpar();
  await pool.end();
});
/** Cada caso, e o arquivo seguinte, começa sem teste nem execução de outro na vez. */
async function limpar() {
  await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where situacao in ('na_fila', 'rodando')");
  await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where situacao in ('na_fila', 'rodando', 'parando')");
  // A varredura é da instalação inteira: uma tarefa aberta de outro caso voltaria no meio deste.
  await pool.query("update public.trabalhadores_tarefas set situacao = 'cancelada' where situacao not in ('concluida', 'falhou', 'cancelada')");
}

const motor = {
  responder: async (_admin: unknown, p: { versionId: string }) => ({
    ok: true,
    data: {
      run_id: randomUUID(), status: "ok", final_text: p.versionId === a.versao ? "Resposta antiga" : "Resposta nova", tool_calls: [],
      guardrails: { passou: true }, stub: false, cost_cents: 1, tokens_in: 100, tokens_out: 20,
    },
  }),
  julgar: async () => ({ resultado: "melhor", motivo: "mais_clara", custo_microdolares: 500 }),
} as unknown as MotorDoEnsaio;
/** O relógio até o teste terminar. */
async function rodar() {
  for (let i = 0; i < 12 && (await avancarEnsaios(admin, pool, "r", motor)) > 0; i += 1);
}
const PERGUNTA = [{ pergunta: "Vocês entregam no bairro?" }];
const ctx = (t: Trabalho) => ({
  admin, orgId: e.org, tarefaId: t.tarefa_id, execucaoId: t.execucao_id, trabalhadorId: e.trabalhador, autor: dono.userId, papel: "admin",
  funcoes: ["testador"], autonomia: 4, requestId: "r", tokenId: null,
}) as unknown as CtxDoTrabalhador;
type Resposta = { ensaio_id: string; volta_com_o_resultado?: boolean };
const pedirTeste = (t: Trabalho, alvo: { proposta_id: string } | { agent_id: string; versao_candidata_id: string }): Promise<Resposta> =>
  SERVICOS.ensaiar(ctx(t), { ...alvo, casos: PERGUNTA });

/** Uma tarefa em execução que preparou uma proposta. */
async function comProposta() {
  const p = await propondo(e);
  const { id } = await pedir(admin, p, "agente.alterar", { agent_id: a.agente, instrucoes: { anexar_ao_final: "Entrega em dois dias." } });
  const [t] = await linhas<Trabalho>("select organization_id, id as execucao_id, tarefa_id, posse_id from public.trabalhadores_execucoes where id = $1", [p.execucaoId]);
  return { t: t!, tarefa: p.tarefaId, proposta: id };
}
/** Uma tarefa em execução que só testa: compara uma versão do agente, sem proposta. */
async function soTeste() {
  const versao = randomUUID();
  await versaoDoAgente({ org: e.org, agente: a.agente, id: versao, numero: 2, prompt: "Rascunho.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
  await criar(e, { tipo: "testar" });
  const t = await reivindicarSempre();
  return { t, tarefa: t.tarefa_id, alvo: { agent_id: a.agente, versao_candidata_id: versao } };
}
/** A proposta foi testada, o teste terminou, e a volta espera a vez. */
async function naFila() {
  const p = await comProposta();
  await pedirTeste(p.t, { proposta_id: p.proposta });
  await encerrar(p.t);
  await rodar();
  expect(await execucoes(p.tarefa)).toEqual(["concluida", "na_fila"]);
  return p;
}
/** A pessoa pausa enquanto testa e retoma depois: a volta entra na fila pelo botão, e não pelo aviso do teste. */
async function retomada(antesDeRetomar: (tarefaId: string) => Promise<unknown> = async () => null) {
  const p = await comProposta();
  await pedirTeste(p.t, { proposta_id: p.proposta });
  await encerrar(p.t);
  await mudar(e, p.tarefa, "pausar");
  await rodar();
  await antesDeRetomar(p.tarefa);
  await mudar(e, p.tarefa, "retomar");
  expect(await execucoes(p.tarefa)).toEqual(["concluida", "na_fila"]);
  return p;
}
const delegada = (mae: string) => criar(e, { tipo: "testar", tarefa_mae_id: mae });
const medir = (tarefaId: string, propostaId: string) =>
  valor<string>(
    `insert into public.trabalhadores_avaliacoes (organization_id, tarefa_id, proposta_id, indicador, janela_inicio, medir_em)
     values ($1, $2, $3, 'atendimentos', now(), now() + interval '30 days') returning id`, [e.org, tarefaId, propostaId]);
const avaliacao = (id: string) => valor<string>("select situacao from public.trabalhadores_avaliacoes where id = $1", [id]);
const ensaio = (id: string) => valor<string>("select situacao from public.trabalhadores_ensaios where id = $1", [id]);
const proposta = (id: string) => valor<string>("select situacao from public.trabalhadores_propostas where id = $1", [id]);
const liberada = (id: string) =>
  linhas<{ motivo: string }>("select dados ->> 'motivo' as motivo from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'tarefa_liberada'", [id]).then((l) => l.map((x) => x.motivo));
const naTela = async (de: { tarefaId: string } | { propostaId: string }) => (await import("@/lib/trabalhadores/ensaio/volta")).testeQueVolta(e.org, de);
const envelhecer = (ensaioId: string, horas: number) =>
  pool.query("update public.trabalhadores_ensaios set created_at = now() - make_interval(hours => $2), gasto_em = null, esperou_em = null where id = $1", [ensaioId, horas]);

describe("volta", () => {
  it("com proposta: a tarefa em revisão volta, e a pessoa continua podendo decidir a mesma proposta", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    const { ensaio_id } = await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    expect(await estado(tarefa)).toBe("em_revisao");
    expect(await naTela({ tarefaId: tarefa })).toEqual({ ensaio_id, situacao: "na_fila", momento: "esperando" });

    await rodar();
    expect(await ensaio(ensaio_id)).toBe("concluido");
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    expect(await liberada(tarefa)).toEqual(["teste_terminou"]);
    expect(await naTela({ propostaId: id })).toEqual({ ensaio_id, situacao: "concluido", momento: "lendo" });

    const volta = await reivindicarSempre();
    expect(volta.tarefa_id).toBe(tarefa);
    expect(await naTela({ tarefaId: tarefa })).toEqual({ ensaio_id, situacao: "concluido", momento: "lendo" });
    const visto = (await SERVICOS.verTrabalho(ctx(volta))) as { testes: unknown };
    expect(visto.testes).toEqual([{ ensaio_id, proposta_id: id, situacao: "concluido", placar: expect.objectContaining({ melhor: 1, pior: 0 }) }]);
    await entregar(volta);
    await encerrar(volta);
    expect([await estado(tarefa), await proposta(id), (await execucoes(tarefa)).length]).toEqual(["em_revisao", "em_revisao", 2]);
    expect(await naTela({ tarefaId: tarefa })).toBeNull();
    await decidir(admin, e.org, id, dono, "rejeitar");
    expect(await estado(tarefa)).toBe("concluida");
  });

  it("sem proposta e sem entrega: acompanha o teste em vez de falhar, e conclui depois de ler", async () => {
    const { t, tarefa, alvo } = await soTeste();
    expect((await pedirTeste(t, alvo)).volta_com_o_resultado).toBe(true);
    expect(await encerrar(t)).toBe("concluida");
    expect(await estado(tarefa)).toBe("acompanhando");
    await varrer();
    expect(await estado(tarefa)).toBe("acompanhando");
    await rodar();
    expect(await estado(tarefa)).toBe("na_fila");
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["concluida", ["concluida", "concluida"]]);
  });

  it("quem volta é quem pediu: o testador que testou a proposta de outra tarefa, não a dona dela", async () => {
    const { t, tarefa: mae, proposta: id } = await comProposta();
    const testador = await contratar(e.org, { nome: "Testador", funcoes: ["testador"] });
    const filha = await valor<string>("select public.fn_trabalhadores_criar_tarefa($1, $2, $3)", [e.org, e.autor, JSON.stringify({
      titulo: "Testar", pedido: "Teste fictício", tipo: "testar", trabalhador_id: testador, tarefa_mae_id: mae, execucao_mae_id: t.execucao_id })]);
    await encerrar(t);
    const f = await reivindicarSempre();
    expect(f.tarefa_id).toBe(filha);
    const { ensaio_id } = await pedirTeste(f, { proposta_id: id });
    await encerrar(f);
    expect(await estado(filha)).toBe("acompanhando");
    await rodar();
    expect(await ensaio(ensaio_id)).toBe("concluido");
    expect([await execucoes(filha), await execucoes(mae)]).toEqual([["concluida", "na_fila"], ["concluida"]]);
  });

  it("a proposta decidida com o testador esperando, ou já na fila: ele conclui, e a entrega diz por que não há conclusão", async () => {
    for (const terminou of [false, true]) {
      const { t, proposta: id, tarefa: mae } = await comProposta();
      const filha = await valor<string>("select public.fn_trabalhadores_criar_tarefa($1, $2, $3)", [e.org, e.autor, JSON.stringify({
        titulo: "Testar", pedido: "Teste fictício", tipo: "testar", trabalhador_id: e.trabalhador, tarefa_mae_id: mae, execucao_mae_id: t.execucao_id })]);
      await encerrar(t);
      const f = await reivindicarSempre();
      await pedirTeste(f, { proposta_id: id });
      await encerrar(f);
      if (terminou) await rodar();
      await decidir(admin, e.org, id, dono, "rejeitar");
      expect([await estado(filha), (await execucoes(filha)).length]).toEqual(["concluida", terminou ? 2 : 1]);
      expect(await linhas("select tipo, titulo, execucao_id from public.trabalhadores_entregas where tarefa_id = $1", [filha]))
        .toEqual([{ tipo: "texto", titulo: "O trabalhador não chegou a ler o teste", execucao_id: null }]);
      await rodar();
      expect(await estado(filha)).toBe("concluida");
    }
  });

  it("pedir de novo o mesmo teste, em outra execução, também volta, e conta uma vez só", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    const primeiro = await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await pool.query("update public.trabalhadores_propostas set situacao = 'ajuste_pedido' where id = $1", [id]);
    await comentar(e, tarefa, "pedido_de_ajuste");
    const outra = await reivindicarSempre();
    await pool.query("update public.trabalhadores_propostas set situacao = 'em_revisao' where id = $1", [id]);
    const repetido = (await SERVICOS.ensaiar(ctx(outra), { proposta_id: id })) as Resposta;
    expect(repetido).toMatchObject({ ensaio_id: primeiro.ensaio_id, volta_com_o_resultado: true });
    expect(await encerrar(outra)).toBe("concluida");
    const { podeVoltar } = await import("@/lib/trabalhadores/ensaio/volta");
    const quem = { tarefaId: tarefa, execucaoId: outra.execucao_id };
    await pool.query("select public.fn_trabalhadores_evento($1, $2, null, 'ensaio_iniciado', 'servidor', null, $3)", [e.org, tarefa, JSON.stringify({ ensaio_id: randomUUID(), volta: true })]);
    // Três marcas, dois testes: ainda cabe um.
    expect(await podeVoltar(pool as never, e.org, quem, null)).toEqual({ cabe: true, marcada: false });
    await rodar();
    expect((await execucoes(tarefa)).at(-1)).toBe("na_fila");
  });

  it("com pergunta aberta, o teste espera a resposta, e a volta dela o lê", async () => {
    const { t, tarefa, alvo } = await soTeste();
    await pedirTeste(t, alvo);
    await perguntar(e, t);
    await encerrar(t);
    await rodar();
    await varrer();
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["aguardando_resposta", ["concluida"]]);
    const pergunta = await valor("select id from public.trabalhadores_comentarios where tarefa_id = $1 and tipo = 'pergunta'", [tarefa]);
    await pool.query("select public.fn_trabalhadores_comentar($1, $2, 'resposta', 'Resposta fictícia', $3, null, null, $4)", [e.org, tarefa, e.autor, pergunta]);
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    expect([await estado(tarefa), (await execucoes(tarefa)).length]).toEqual(["concluida", 2]);
  });

  it("mãe com proposta e parte delegada aberta: volta quando a parte termina, com a proposta ainda em revisão", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    const filha = await valor<string>("select public.fn_trabalhadores_criar_tarefa($1, $2, $3)", [e.org, e.autor, JSON.stringify({
      titulo: "Parte", pedido: "Parte fictícia", tipo: "testar", trabalhador_id: e.trabalhador, tarefa_mae_id: tarefa, execucao_mae_id: t.execucao_id })]);
    await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await rodar();
    await varrer();
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["em_revisao", ["concluida"]]);
    const f = await reivindicarSempre();
    expect(f.tarefa_id).toBe(filha);
    await entregar(f);
    await encerrar(f);
    await varrer();
    expect([await execucoes(tarefa), await proposta(id)]).toEqual([["concluida", "na_fila"], "em_revisao"]);
  });

  it("o teste termina com a execução ainda rodando: ela abre outra ao encerrar, uma só", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await rodar();
    expect(await execucoes(tarefa)).toEqual(["rodando"]);
    await encerrar(t);
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    expect(await execucoes(tarefa)).toEqual(["concluida", "concluida"]);
  });

  it("dois relógios ao mesmo tempo, e o pedido repetido, não abrem duas execuções", async () => {
    const { t, tarefa, alvo } = await soTeste();
    const { ensaio_id } = await pedirTeste(t, alvo);
    await encerrar(t);
    await envelhecer(ensaio_id, 2);
    // Os dois chegam juntos ao fechamento e param na fila, que está com outra conexão.
    const outra = await pool.connect();
    try {
      await outra.query("begin");
      await outra.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
      const relogios = Promise.all([rodar(), rodar()]);
      await vi.waitFor(async () => expect(await valor("select count(*)::int from pg_locks where locktype = 'advisory' and not granted")).toBe(2), { timeout: 10_000 });
      await outra.query("commit");
      await relogios;
    } finally {
      outra.release();
    }
    await rodar();
    expect(await valor("select count(*)::int from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'ensaio_concluido'", [tarefa])).toBe(1);
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    expect(await liberada(tarefa)).toEqual(["teste_terminou"]);
    const acordar = () => valor("select public.fn_trabalhadores_acordar($1, $2, 'teste_terminou')", [e.org, tarefa]);
    // A que já está na fila é a mesma.
    await acordar();
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    expect(await acordar()).toBeNull();
    expect((await execucoes(tarefa)).length).toBe(2);
  });

  it("teste parado volta como falho", async () => {
    const { t, tarefa, alvo } = await soTeste();
    const { ensaio_id } = await pedirTeste(t, alvo);
    await encerrar(t);
    await envelhecer(ensaio_id, 2);
    await rodar();
    expect([await ensaio(ensaio_id), await estado(tarefa)]).toEqual(["falhou", "na_fila"]);
    expect(await naTela({ tarefaId: tarefa })).toEqual({ ensaio_id, situacao: "falhou", momento: "lendo" });
  });

  it("pausada não volta; retomar lê o resultado", async () => {
    const { t, tarefa, alvo } = await soTeste();
    await pedirTeste(t, alvo);
    await encerrar(t);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'pausada' where id = $1", [tarefa]);
    await rodar();
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["pausada", ["concluida"]]);
    await mudar(e, tarefa, "retomar");
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
  });
});

describe("não volta", () => {
  it("cancelada, também com a execução ainda parando: o teste segue e não acorda ninguém", async () => {
    const um = await soTeste();
    const { ensaio_id } = await pedirTeste(um.t, um.alvo);
    await encerrar(um.t);
    await mudar(e, um.tarefa, "cancelar");
    await rodar();
    expect(await ensaio(ensaio_id)).toMatch(/concluido|falhou/);
    expect([await estado(um.tarefa), await execucoes(um.tarefa)]).toEqual(["cancelada/cancelada_pela_pessoa", ["concluida"]]);

    await criar(e, { tipo: "testar" });
    const t = await reivindicarSempre();
    await pedirTeste(t, um.alvo);
    await mudar(e, t.tarefa_id, "cancelar");
    expect(await execucoes(t.tarefa_id)).toEqual([expect.stringMatching(/^parando/)]);
    await rodar();
    await encerrar(t);
    expect((await execucoes(t.tarefa_id)).length).toBe(1);
    expect(await estado(t.tarefa_id)).toMatch(/^cancelada/);
  });

  it("proposta já decidida", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    const { ensaio_id } = await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await decidir(admin, e.org, id, dono, "rejeitar");
    expect(await estado(tarefa)).toBe("concluida");
    await rodar();
    expect(await ensaio(ensaio_id)).toMatch(/concluido|falhou/);
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["concluida", ["concluida"]]);
  });

  it("a decisão que entra entre o fim do teste e o despertar vence, em duas conexões", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    const { ensaio_id } = await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await envelhecer(ensaio_id, 2);
    const pessoa = await pool.connect();
    try {
      await pessoa.query("begin");
      await pessoa.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
      await pessoa.query("update public.trabalhadores_propostas set situacao = 'rejeitada' where id = $1", [id]);
      const relogio = rodar();
      await vi.waitFor(async () => expect(await valor("select count(*)::int from pg_locks where locktype = 'advisory' and not granted")).toBe(1), { timeout: 10_000 });
      expect(await ensaio(ensaio_id)).not.toBe("falhou");
      await pessoa.query("commit");
      await relogio;
    } finally {
      pessoa.release();
    }
    expect([await ensaio(ensaio_id), await execucoes(tarefa)]).toEqual(["falhou", ["concluida"]]);
  });

  it("decidir com a volta já na fila: ela sai da fila sem rodar, e a tarefa segue a decisão", async () => {
    for (const [decisao, fim] of [["rejeitar", "concluida"], ["aprovar", "em_revisao"]] as const) {
      const { tarefa, proposta: id } = await naFila();
      await decidir(admin, e.org, id, dono, decisao);
      expect([decisao, await estado(tarefa), await execucoes(tarefa)]).toEqual([decisao, fim, ["concluida", "cancelada"]]);
      expect(await reivindicar()).toBeNull();
    }
  });

  it("pedir ajuste com a volta na fila: quem roda é o pedido da pessoa", async () => {
    const { tarefa, proposta: id } = await naFila();
    await decidir(admin, e.org, id, dono, "pedir_ajuste", { comentario: "Diga três dias." });
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    expect((await reivindicarSempre()).tarefa_id).toBe(tarefa);
  });

  it("a pessoa pede um ajuste com a volta na fila, e depois rejeita a proposta: o pedido dela ainda roda", async () => {
    const { tarefa, proposta: id } = await naFila();
    await comentar(e, tarefa, "pedido_de_ajuste");
    await decidir(admin, e.org, id, dono, "rejeitar");
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    expect((await reivindicarSempre()).tarefa_id).toBe(tarefa);
  });

  it("pausada e retomada depois do teste: aprovar também tira a volta da fila", async () => {
    const { tarefa, proposta: id } = await retomada();
    await decidir(admin, e.org, id, dono, "aprovar");
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["em_revisao", ["concluida", "cancelada"]]);
    expect(await reivindicar()).toBeNull();
  });

  it("pausada e retomada depois do teste: quem pediu perde o acesso, e a proposta e a medição ficam", async () => {
    const { tarefa, proposta: id } = await retomada();
    const medicao = await medir(tarefa, id);
    await SEM_ACESSO();
    for (let n = 0; n < 3; n += 1) await varrer();
    expect([await estado(tarefa), await proposta(id), await avaliacao(medicao)]).toEqual(["em_revisao", "em_revisao", "agendada"]);
    expect(await execucoes(tarefa)).toEqual(["concluida", "cancelada/autor_sem_acesso"]);
  });

  it("retomada com um pedido de ajuste por ler não é volta do teste: a decisão não a tira da fila", async () => {
    const { tarefa, proposta: id } = await retomada((t) => comentar(e, t, "pedido_de_ajuste"));
    expect(await liberada(tarefa)).toEqual([]);
    await decidir(admin, e.org, id, dono, "rejeitar");
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
    expect((await reivindicarSempre()).tarefa_id).toBe(tarefa);
  });

  it("decidir com a volta já rodando: ela termina, e não prepara outra proposta no lugar da decidida", async () => {
    const { tarefa, proposta: id } = await naFila();
    const volta = await reivindicarSempre();
    const quem = { orgId: e.org, tarefaId: tarefa, execucaoId: volta.execucao_id, trabalhadorId: e.trabalhador, autor: e.autor, funcoes: ["treinador"], autonomia: 4, requestId: "r" } as QuemPropoe;
    const outra = (texto: string, substituiId?: string) => proporMudanca(admin, pool, quem, {
      operacao: "agente.alterar", conteudo: { agent_id: a.agente, instrucoes: { anexar_ao_final: texto } }, titulo: "Mudança fictícia", justificativa: null, substituiId });
    // Controle: antes da decisão, ela ainda pode preparar.
    const emRevisao = await outra("Entrega em três dias.");
    await decidir(admin, e.org, id, dono, "rejeitar");
    await expect(outra("Entrega em quatro dias.")).rejects.toMatchObject({ codigo: "proposta_ja_decidida" });
    await expect(outra("Entrega em quatro dias.", id)).rejects.toMatchObject({ codigo: "proposta_ja_decidida" });
    expect(await valor("select count(*)::int from public.trabalhadores_propostas where tarefa_id = $1", [tarefa])).toBe(2);
    // A outra proposta da tarefa ainda espera decisão: essa ela pode trocar.
    const trocada = await outra("Entrega em seis dias.", emRevisao.id);
    expect([await proposta(emRevisao.id), await proposta(trocada.id)]).toEqual(["substituida", "em_revisao"]);
    // A pessoa pede outra coisa: aí ela pode.
    await comentar(e, tarefa, "pedido_de_ajuste");
    await outra("Entrega em cinco dias.");
  });

  it("a volta que espera 7 dias na fila sai sozinha: a proposta, a medição e a parte delegada ficam", async () => {
    const { tarefa, proposta: id } = await naFila();
    const filha = await delegada(tarefa);
    const medicao = await medir(tarefa, id);
    await pool.query("update public.trabalhadores_execucoes set created_at = now() - interval '8 days' where tarefa_id = $1 and situacao = 'na_fila'", [tarefa]);
    await varrer();
    expect(await execucoes(tarefa)).toEqual(["concluida", "cancelada/esperou_demais"]);
    expect([await estado(tarefa), await proposta(id), await avaliacao(medicao), await estado(filha)]).toEqual(["em_revisao", "em_revisao", "agendada", "na_fila"]);
  });

  it("aprovada, com medição agendada: nada volta, e a medição fica", async () => {
    const { tarefa, proposta: id } = await naFila();
    await decidir(admin, e.org, id, dono, "aprovar");
    await pool.query("update public.trabalhadores_propostas set situacao = 'aplicada' where id = $1", [id]);
    const medicao = await medir(tarefa, id);
    await varrer();
    await pool.query("update public.trabalhadores_execucoes set created_at = now() - interval '8 days' where tarefa_id = $1", [tarefa]);
    await varrer();
    expect([await estado(tarefa), await avaliacao(medicao), await execucoes(tarefa)]).toEqual(["acompanhando", "agendada", ["concluida", "cancelada"]]);
  });

  const SEM_ACESSO = () => pool.query("update public.user_organizations set role = 'agent' where user_id = $1", [e.autor]);
  it("quem pediu perde o acesso com a volta na fila: a proposta e a medição ficam, e nada roda de novo", async () => {
    const { tarefa, proposta: id } = await naFila();
    const medicao = await medir(tarefa, id);
    await SEM_ACESSO();
    for (let n = 0; n < 3; n += 1) await varrer();
    expect([await estado(tarefa), await proposta(id), await avaliacao(medicao)]).toEqual(["em_revisao", "em_revisao", "agendada"]);
    expect(await execucoes(tarefa)).toEqual(["concluida", "cancelada/autor_sem_acesso"]);
  });

  it.each([
    ["quem pediu perde o acesso", "autor_sem_acesso", SEM_ACESSO],
    ["a empresa desliga os trabalhadores", "empresa_desligada", () => pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', 'false') where id = $1", [e.org])],
  ])("%s com a volta rodando: só a execução sai, e a proposta e a medição ficam", async (_nome, motivo, acontece) => {
    const { tarefa, proposta: id } = await naFila();
    const medicao = await medir(tarefa, id);
    const volta = await reivindicarSempre();
    await acontece();
    expect(await sinal(volta)).toBe("pare");
    await encerrar(volta);
    for (let n = 0; n < 2; n += 1) await varrer();
    expect([await estado(tarefa), await proposta(id), await avaliacao(medicao)]).toEqual(["em_revisao", "em_revisao", "agendada"]);
    expect(await execucoes(tarefa)).toEqual(["concluida", `cancelada/${motivo}`]);
  });

  it("a conta desconectada com a volta rodando também só tira a execução", async () => {
    const { tarefa, proposta: id } = await naFila();
    const volta = await reivindicarSempre();
    // O que `sinal` grava quando a conta foi desconectada. O caminho inteiro tem teste em conta-ligada.
    await pool.query("update public.trabalhadores_execucoes set situacao = 'parando', motivo_falha = 'cancelada_pela_pessoa' where id = $1", [volta.execucao_id]);
    await encerrar(volta);
    expect([await estado(tarefa), await proposta(id)]).toEqual(["em_revisao", "em_revisao"]);
  });

  it("o canal apagado com a volta na fila não leva a proposta junto", async () => {
    const { tarefa, proposta: id } = await naFila();
    await pool.query("update public.trabalhadores_tarefas set limitada_a_canal = true, canal_id = null where id = $1", [tarefa]);
    for (let n = 0; n < 2; n += 1) await varrer();
    expect([await estado(tarefa), await proposta(id), await execucoes(tarefa)]).toEqual(["em_revisao", "em_revisao", ["concluida", "cancelada/limite_apagado"]]);
  });

  it("cancelada pela pessoa com a volta na fila: a tarefa e a proposta saem, como sempre", async () => {
    const { tarefa, proposta: id } = await naFila();
    await mudar(e, tarefa, "cancelar");
    expect([await estado(tarefa), await proposta(id)]).toEqual(["cancelada/cancelada_pela_pessoa", "vencida"]);
  });

  it("a volta que repete por falha passageira, e a que abriu ao encerrar, continuam sendo só do teste", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await rodar();
    await encerrar(t);
    expect(await liberada(tarefa)).toEqual(["teste_terminou"]);
    await encerrar(await reivindicarSempre(), "fornecedor_fora");
    expect(await execucoes(tarefa)).toEqual(["concluida", "falhou/fornecedor_fora", "na_fila"]);
    await decidir(admin, e.org, id, dono, "rejeitar");
    expect([await estado(tarefa), (await execucoes(tarefa)).at(-1)]).toEqual(["concluida", "cancelada"]);
  });

  it("teste pedido por uma pessoa, ou por um aplicativo que ainda não marca a volta", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await encerrar(t);
    await criarEnsaio(admin, pool, { orgId: e.org, autor: dono.userId, requestId: "r", por: "pessoa" }, { proposta_id: id, casos: PERGUNTA });
    await rodar();
    await valor("select public.fn_trabalhadores_acordar($1, $2, 'teste_terminou')", [e.org, tarefa]);
    expect([await estado(tarefa), await execucoes(tarefa)]).toEqual(["em_revisao", ["concluida"]]);
    expect(await naTela({ tarefaId: tarefa })).toBeNull();
  });

  it("análise pela metade: o relatório sem entrega falha, com teste pedido ou não", async () => {
    const { t, tarefa, alvo } = await soTeste();
    await pool.query(
      `insert into public.trabalhadores_relatorios (organization_id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
       values ($1, $2, '2030-01-01', '2030-01-02', 1, 1)`, [e.org, t.execucao_id]);
    await pedirTeste(t, alvo);
    await encerrar(t);
    expect(await estado(tarefa)).toBe("falhou/sem_entrega");
    await rodar();
    expect([await estado(tarefa), (await execucoes(tarefa)).length]).toEqual(["falhou/sem_entrega", 1]);
  });

  it("quem pediu perdeu o acesso: a proposta em revisão continua de pé", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await pool.query("update public.user_organizations set role = 'agent' where user_id = $1", [e.autor]);
    await rodar();
    await varrer();
    expect([await proposta(id), await execucoes(tarefa)]).toEqual(["em_revisao", ["concluida"]]);
  });

  it("outra empresa não é tocada, nem com a marca do mesmo teste na linha do tempo dela", async () => {
    const minha = e;
    const outra = await abrirEmpresa();
    const alheia = await criar(outra);
    const dela = await reivindicarSempre();
    const { t, tarefa, alvo } = await soTesteEm(minha, dela);
    const { ensaio_id } = await pedirTeste(t, alvo);
    await valor("select public.fn_trabalhadores_evento($1, $2, null, 'ensaio_iniciado', 'servidor', null, $3)", [outra.org, alheia, JSON.stringify({ ensaio_id, volta: true })]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'acompanhando' where id = $1", [alheia]);
    await encerrar(t);
    const antes = await linhas("select tipo from public.trabalhadores_eventos where tarefa_id = $1", [alheia]);
    await rodar();
    expect(await estado(tarefa)).toBe("na_fila");
    expect([await estado(alheia), (await execucoes(alheia)).length]).toEqual(["acompanhando", 1]);
    expect(await linhas("select tipo from public.trabalhadores_eventos where tarefa_id = $1", [alheia])).toEqual(antes);
    expect(await valor("select public.fn_trabalhadores_teste_pedido($1, $2)", [outra.org, alheia])).toBeNull();
  });
});
/** Com uma execução por vez na instalação, a da outra empresa termina antes. */
async function soTesteEm(empresa: Empresa, antes: Trabalho) {
  await entregar(antes);
  await encerrar(antes);
  e = empresa;
  return soTeste();
}

describe("limites", () => {
  it("três voltas por tarefa; no quarto pedido o trabalhador fica sabendo que não volta", async () => {
    const { t, tarefa, alvo } = await soTeste();
    let vez = t;
    for (let n = 1; n <= 3; n += 1) {
      expect((await pedirTeste(vez, alvo)).volta_com_o_resultado).toBe(true);
      await encerrar(vez);
      await rodar();
      vez = await reivindicarSempre();
      expect(vez.tarefa_id).toBe(tarefa);
    }
    expect((await pedirTeste(vez, alvo)).volta_com_o_resultado).toBe(false);
    await entregar(vez);
    await encerrar(vez);
    expect(await estado(tarefa)).toBe("concluida");
    await rodar();
    expect([await estado(tarefa), (await execucoes(tarefa)).length]).toEqual(["concluida", 4]);
  });

  it("teste que nunca fecha: em 24 horas a tarefa sai da espera, mesmo sem o relógio dos testes", async () => {
    const { t, tarefa, alvo } = await soTeste();
    const { ensaio_id } = await pedirTeste(t, alvo);
    await encerrar(t);
    const idade = (horas: number) =>
      pool.query("update public.trabalhadores_eventos set created_at = now() - make_interval(hours => $2) where tarefa_id = $1 and tipo = 'ensaio_iniciado'", [tarefa, horas]);
    await idade(23);
    await varrer();
    expect(await estado(tarefa)).toBe("acompanhando");
    await idade(25);
    await varrer();
    expect([await ensaio(ensaio_id), await estado(tarefa), await liberada(tarefa)]).toEqual(["na_fila", "na_fila", ["teste_terminou"]]);
  });

  it("se acordar falhar, o teste fecha assim mesmo, e a varredura traz a tarefa", async () => {
    const { t, tarefa, alvo } = await soTeste();
    const { ensaio_id } = await pedirTeste(t, alvo);
    await encerrar(t);
    await pool.query("alter function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) rename to fn_trabalhadores_acordar_fora");
    try {
      await rodar();
    } finally {
      await pool.query("alter function public.fn_trabalhadores_acordar_fora(uuid, uuid, text, uuid) rename to fn_trabalhadores_acordar");
    }
    expect([await ensaio(ensaio_id), await estado(tarefa)]).toEqual(["concluido", "acompanhando"]);
    await varrer();
    expect(await execucoes(tarefa)).toEqual(["concluida", "na_fila"]);
  });

  it("acordar falha com a tarefa em revisão: a varredura traz, uma vez", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await pool.query("alter function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) rename to fn_trabalhadores_acordar_fora");
    try {
      await rodar();
    } finally {
      await pool.query("alter function public.fn_trabalhadores_acordar_fora(uuid, uuid, text, uuid) rename to fn_trabalhadores_acordar");
    }
    expect(await execucoes(tarefa)).toEqual(["concluida"]);
    for (let n = 0; n < 2; n += 1) await varrer();
    expect([await execucoes(tarefa), await proposta(id)]).toEqual([["concluida", "na_fila"], "em_revisao"]);
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    await varrer();
    expect((await execucoes(tarefa)).length).toBe(2);
  });

  it("o teste que fecha depois das 24 horas não traz a tarefa pela segunda vez", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await pool.query("update public.trabalhadores_eventos set created_at = now() - interval '25 hours' where tarefa_id = $1 and tipo = 'ensaio_iniciado'", [tarefa]);
    await varrer();
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    await rodar();
    await varrer();
    expect([await estado(tarefa), (await execucoes(tarefa)).length]).toEqual(["em_revisao", 2]);
  });

  it("a busca de quem espera o teste lê só os eventos da árvore dela, e não os da empresa inteira", async () => {
    const { t, alvo } = await soTeste();
    const { ensaio_id } = await pedirTeste(t, alvo);
    const outra = await criar(e);
    const db = await pool.connect();
    try {
      await db.query("begin");
      await db.query(
        `insert into public.trabalhadores_eventos (organization_id, tarefa_id, seq, tipo, ator, dados)
         select $1, $2, 1000 + n, 'ensaio_iniciado', 'servidor', '{"volta": true, "ensaio_id": "outro"}' from generate_series(1, 20000) n`, [e.org, outra]);
      await db.query("analyze public.trabalhadores_eventos");
      type No = { Alias?: string; "Actual Rows"?: number; "Actual Loops"?: number; "Rows Removed by Filter"?: number; Plans?: No[] };
      const nos = (n: No): No[] => [n, ...(n.Plans ?? []).flatMap(nos)];
      let lidos = 0;
      const espia = { query: async (texto: string, valores: unknown[]) => {
        const { rows } = await db.query(`explain (analyze, format json) ${texto}`, valores);
        for (const n of nos(rows[0]["QUERY PLAN"][0].Plan).filter((x) => x.Alias === "v")) {
          lidos += ((n["Actual Rows"] ?? 0) + (n["Rows Removed by Filter"] ?? 0)) * (n["Actual Loops"] ?? 1);
        }
        return db.query(texto, valores);
      } };
      const { quemEspera } = await import("@/lib/trabalhadores/ensaio/volta");
      expect(await quemEspera(espia as never, e.org, ensaio_id)).toEqual([t.tarefa_id]);
      expect(lidos).toBeGreaterThan(0);
      expect(lidos).toBeLessThan(100);
    } finally {
      await db.query("rollback");
      db.release();
    }
  });

  it("a linha do tempo guarda só código, id e contagem", async () => {
    const { t, tarefa, alvo } = await soTeste();
    await pedirTeste(t, alvo);
    await encerrar(t);
    await rodar();
    const gravados = await linhas<{ dados: Record<string, unknown> }>(
      "select dados from public.trabalhadores_eventos where tarefa_id = $1 and tipo in ('ensaio_iniciado', 'ensaio_concluido', 'tarefa_liberada') order by seq", [tarefa]);
    expect(gravados.map((g) => Object.keys(g.dados).sort())).toEqual([
      ["casos", "ensaio_id", "volta"], ["casos", "ensaio_id", "igual", "melhor", "pior", "sem_veredito", "situacao"], ["motivo"],
    ]);
    expect(JSON.stringify(gravados)).not.toMatch(/entregam|Resposta/);
  });
});
