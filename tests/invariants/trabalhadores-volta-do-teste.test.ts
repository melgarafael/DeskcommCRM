import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { avancarEnsaios, criarEnsaio, type MotorDoEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { SERVICOS } from "@/lib/trabalhadores/ferramentas/ligacao";
import type { CtxDoTrabalhador } from "@/lib/trabalhadores/ferramentas/servicos";

import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, decidir, pedir, pessoaDe, propondo, versaoDoAgente } from "../support/propostas-pg";
import {
  abrirEmpresa, contratar, criar, encerrar, entregar, execucoes, instalar, linhas, mudar, pool, reivindicarSempre, tarefa as estado, valor, varrer,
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

  it("decidir com a volta já na fila: a decisão vale, e ela não se perde quando a execução termina", async () => {
    const { t, tarefa, proposta: id } = await comProposta();
    await pedirTeste(t, { proposta_id: id });
    await encerrar(t);
    await rodar();
    await decidir(admin, e.org, id, dono, "rejeitar");
    const volta = await reivindicarSempre();
    await entregar(volta);
    await encerrar(volta);
    expect([await proposta(id), await estado(tarefa), (await execucoes(tarefa)).length]).toEqual(["rejeitada", "concluida", 2]);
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
