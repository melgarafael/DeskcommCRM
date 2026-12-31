import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, erro, execucoes, instalar, ligarConta, linhas, membro, mudar, pool, propor, reivindicar,
  reivindicarSempre, tarefa, valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: por onde uma execução se abre, em nome de quem, e o que segura o fim da tarefa. Só dados fictícios. */
beforeAll(async () => {
  await instalar();
});
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
  await pool.query("delete from public.trabalhadores_contas");
});
afterAll(() => pool.end());

const entregarEEncerrar = async (t: Trabalho) => {
  await entregar(t);
  return encerrar(t);
};
const autorDaUltima = (id: string) =>
  valor<string>("select autor from public.trabalhadores_execucoes where tarefa_id = $1 order by tentativa desc limit 1", [id]);

describe("Trabalhadores: quem age numa tarefa responde por ela, e só por ela", () => {
  /** `daConta` roda na conta de `e.autor`; `e.trabalhador` não usa a de ninguém. */
  async function cenario() {
    const e = await abrirEmpresa();
    const daConta = await contratar(e.org, { nome: "Bia", programa: "claude_code", modalidade: "conta" });
    await ligarConta(e);
    return { e, daConta, colega: { ...e, autor: await membro(e.org) } };
  }
  const pegarDaConta = () => reivindicar("claude_code", "conta");
  /** A mãe, na conta, espera uma filha que outro trabalhador faz. */
  async function maeEFilha(dados = {}) {
    const c = await cenario();
    const mae = await criar(c.e, { trabalhador_id: c.daConta });
    const t = (await pegarDaConta())!;
    const filha = await criar(c.e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
    return { ...c, mae, t, filha, ...dados };
  }
  const deQuem = async (id: string) => {
    const pega = await pegarDaConta();
    return [await autorDaUltima(id), pega?.tarefa_id ?? null, await tarefa(id)];
  };

  it("a filha terminou sozinha: a mãe segue em nome de quem a pediu", async () => {
    const { e, mae, t } = await maeEFilha();
    await encerrar(t);
    await entregarEEncerrar(await reivindicarSempre());
    expect(await deQuem(mae)).toEqual([e.autor, mae, "em_execucao"]);
  });

  it("um colega retoma a filha pronta e com isso acorda a mãe: ela segue em nome de quem a pediu", async () => {
    const { e, colega, mae, t, filha } = await maeEFilha();
    await encerrar(t);
    const daFilha = await reivindicarSempre();
    await mudar(e, filha, "pausar");
    await entregarEEncerrar(daFilha);
    expect(await mudar(colega, filha, "retomar")).toBe("concluida");
    expect(await deQuem(mae)).toEqual([e.autor, mae, "em_execucao"]);
  });

  it("um colega cancela a filha: idem", async () => {
    const { e, colega, mae, t, filha } = await maeEFilha();
    await encerrar(t);
    await mudar(colega, filha, "cancelar");
    expect(await deQuem(mae)).toEqual([e.autor, mae, "em_execucao"]);
  });

  it("a dependência terminou, sozinha ou pela ação de um colega: a tarefa começa em nome de quem a pediu", async () => {
    const { e, daConta, colega } = await cenario();
    const sozinha = await criar(e, { trabalhador_id: daConta, depende_de: [await criar(e)] });
    await entregarEEncerrar(await reivindicarSempre());
    expect(await deQuem(sozinha)).toEqual([e.autor, sozinha, "em_execucao"]);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where situacao = 'rodando'");

    const antes = await criar(e);
    const depende = await criar(e, { trabalhador_id: daConta, depende_de: [antes] });
    const t = await reivindicarSempre();
    await mudar(e, antes, "pausar");
    await entregarEEncerrar(t);
    await mudar(colega, antes, "retomar");
    expect(await deQuem(depende)).toEqual([e.autor, depende, "em_execucao"]);
  });

  it.each(["rejeitar", "aprovar"])("a proposta decidida (%s) reabre a mãe em nome de quem decidiu, e o titular pode assumir", async (decisao) => {
    const { e, colega, mae, t } = await maeEFilha();
    const proposta = await propor(t);
    await encerrar(t);
    await entregarEEncerrar(await reivindicarSempre());
    expect(await tarefa(mae)).toBe("em_revisao");
    await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', $3, $4)", [e.org, proposta, decisao, colega.autor]);
    if (decisao === "aprovar") {
      const item = await valor<{ id: string }>("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, proposta]);
      await valor("select public.fn_trabalhadores_fechar_item($1, $2, 'recusado', null, null)", [e.org, item.id]);
    }
    expect(await deQuem(mae)).toEqual([colega.autor, null, "na_fila/conta_de_outra_pessoa"]);
    await comentar(e, mae, "pedido_de_ajuste");
    expect(await deQuem(mae)).toEqual([e.autor, mae, "em_execucao"]);
  });

  it("o relógio acorda em nome de quem a pediu", async () => {
    const { e, mae, t, filha } = await maeEFilha();
    await encerrar(t);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where tarefa_id = $1", [filha]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'falhou', encerrada_em = now() where id = $1", [filha]);
    expect(await varrer()).toBe(1);
    expect(await deQuem(mae)).toEqual([e.autor, mae, "em_execucao"]);
  });
});

describe("Trabalhadores: quem já começou não volta a esperar", () => {
  it("a dependência reaberta e falhada não prende a tarefa que já a usou", async () => {
    const e = await abrirEmpresa();
    const antes = await criar(e);
    const depende = await criar(e, { depende_de: [antes] });
    await entregarEEncerrar(await reivindicarSempre());
    const t = await reivindicarSempre();
    expect(t.tarefa_id).toBe(depende);
    await criar(e, { tarefa_mae_id: depende, execucao_mae_id: t.execucao_id, prioridade: "baixa" });
    await encerrar(t);
    await comentar(e, antes, "pedido_de_ajuste");
    const refeita = await reivindicarSempre();
    expect(refeita.tarefa_id).toBe(antes);
    await encerrar(refeita, "sem_login");
    // Continua esperando só a filha, e segue quando ela termina.
    expect(await tarefa(depende)).toBe("bloqueada");
    await entregarEEncerrar(await reivindicarSempre());
    expect(await tarefa(depende)).toBe("na_fila");
  });
});

describe("Trabalhadores: a hora em que a execução começou", () => {
  it("o que a pessoa escreveu enquanto a vez era disputada já é lido por ela, e o trabalho não se repete", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const c = await pool.connect();
    let vez: Promise<Trabalho>;
    try {
      await c.query("begin");
      await c.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
      vez = reivindicarSempre();
      await pool.query("select pg_sleep(0.4)");
      await c.query("select public.fn_trabalhadores_comentar($1, $2, 'pedido_de_ajuste', 'Ajuste fictício', $3, null, null, null)", [e.org, id, e.autor]);
      await c.query("commit");
    } finally {
      c.release();
    }
    await entregarEEncerrar(await vez);
    expect([await tarefa(id), await execucoes(id)]).toEqual(["concluida", ["concluida"]]);
  });
});

describe("Trabalhadores: o que segura o fim da tarefa", () => {
  async function aplicada(e: Empresa, itens = 1) {
    const id = await criar(e);
    const t = await reivindicarSempre();
    const proposta = await propor(t, itens);
    await encerrar(t);
    await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'aprovar', $3)", [e.org, proposta, e.autor]);
    const pegar = () => valor<{ id: string }>("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, proposta]);
    const fechar = (item: string, situacao: string) => valor("select public.fn_trabalhadores_fechar_item($1, $2, $3, null, null)", [e.org, item, situacao]);
    return { id, proposta, pegar, fechar };
  }
  const agendadas = (e: Empresa, proposta: string) => valor("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [e.org, proposta]);

  it("o último item aplicado não a conclui; quem a solta é o fim do agendamento das medições", async () => {
    const e = await abrirEmpresa();
    const sem = await aplicada(e);
    await sem.fechar((await sem.pegar()).id, "aplicado");
    expect(await tarefa(sem.id)).toBe("acompanhando");
    expect([await agendadas(e, sem.proposta), await agendadas(e, sem.proposta)]).toEqual(["concluida", "concluida"]);

    const com = await aplicada(e);
    await com.fechar((await com.pegar()).id, "aplicado");
    await pool.query(
      `insert into public.trabalhadores_avaliacoes (organization_id, tarefa_id, proposta_id, indicador, janela_inicio, medir_em)
       values ($1, $2, $3, 'atendimentos', now(), now() + interval '7 days')`, [e.org, com.id, com.proposta]);
    expect(await agendadas(e, com.proposta)).toBe("acompanhando");
    expect(await erro(agendadas(await abrirEmpresa(), com.proposta))).toBe("trabalhadores_proposta_inexistente");
  });

  it("pausar e retomar antes de as medições serem agendadas também não a conclui", async () => {
    const e = await abrirEmpresa();
    const p = await aplicada(e);
    const item = await p.pegar();
    await mudar(e, p.id, "pausar");
    await p.fechar(item.id, "aplicado");
    expect(await tarefa(p.id)).toBe("pausada");
    expect(await mudar(e, p.id, "retomar")).toBe("acompanhando");
    expect(await agendadas(e, p.proposta)).toBe("concluida");
  });

  it("nada aplicado não espera medição; e se o aplicativo cair, o relógio solta em dez minutos", async () => {
    const e = await abrirEmpresa();
    const nada = await aplicada(e);
    await nada.fechar((await nada.pegar()).id, "recusado");
    expect(await tarefa(nada.id)).toBe("concluida");
    const caiu = await aplicada(e);
    await caiu.fechar((await caiu.pegar()).id, "aplicado");
    await varrer();
    expect(await tarefa(caiu.id)).toBe("acompanhando");
    await pool.query("update public.trabalhadores_propostas set medicao_pendente_desde = now() - interval '11 minutes' where id = $1", [caiu.proposta]);
    await varrer();
    expect(await tarefa(caiu.id)).toBe("concluida");
  });

  it("item incerto espera alguém conferir", async () => {
    const e = await abrirEmpresa();
    const p = await aplicada(e, 2);
    const [um, dois] = [await p.pegar(), await p.pegar()];
    await p.fechar(um.id, "incerto");
    await p.fechar(dois.id, "aplicado");
    await agendadas(e, p.proposta);
    await varrer();
    expect(await tarefa(p.id)).toBe("em_revisao");
    await p.fechar(um.id, "recusado");
    expect(await agendadas(e, p.proposta)).toBe("concluida");
  });
});

describe("Trabalhadores: o gasto do mês", () => {
  it("o que os ensaios custaram conta no teto da empresa, no mês em que rodaram", async () => {
    const e = await abrirEmpresa();
    const agente = await valor("insert into public.ai_agents (organization_id, name, system_prompt) values ($1, 'Agente fictício', 'x') returning id", [e.org]);
    await pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,custo_por_mes_centavos}', '100') where id = $1", [e.org]);
    await pool.query("insert into public.trabalhadores_ensaios (organization_id, agent_id, custo_microdolares) values ($1, $2, 1000000)", [e.org, agente]);
    const id = await criar(e);
    expect([await reivindicar(), await tarefa(id)]).toEqual([null, "na_fila/limite_do_mes"]);
    await pool.query("update public.trabalhadores_ensaios set created_at = now() - interval '40 days' where organization_id = $1", [e.org]);
    expect((await reivindicarSempre()).tarefa_id).toBe(id);
    expect(await linhas("select motivo from public.trabalhadores_tarefas where id = $1", [id])).toEqual([{ motivo: null }]);
  });
});
