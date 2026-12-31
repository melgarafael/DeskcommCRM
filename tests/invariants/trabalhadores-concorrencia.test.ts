import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import {
  abrirEmpresa, criar, encerrar, erro, execucoes, instalar, linhas, mudar, pool, propor, reivindicar, reivindicarSempre, tarefa, valor,
  varrer, type Empresa,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: as mesmas funções, chamadas ao mesmo tempo em conexões diferentes. */
const RODADAS = 20;
beforeAll(async () => {
  await instalar();
  // Conexões já abertas: a largada é junta de verdade.
  await Promise.all(Array.from({ length: 10 }, () => pool.query("select pg_sleep(0.2)")));
});
beforeEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const vencer = (id: string) =>
  pool.query(
    `update public.trabalhadores_execucoes set iniciada_em = now() - interval '1 hour', prazo_em = now() - interval '3 minutes',
       ultimo_sinal_em = now() - interval '20 minutes' where id = $1`, [id]);

it("cinco reivindicam juntos: um só recebe, os outros recebem nada, sem erro", async () => {
  for (let n = 0; n < RODADAS; n += 1) {
    await pool.query("delete from public.trabalhadores_equipe");
    for (let k = 0; k < 5; k += 1) await criar(await abrirEmpresa());
    const vezes = await Promise.all(Array.from({ length: 5 }, () => reivindicar()));
    expect(vezes.filter(Boolean)).toHaveLength(1);
    expect(await valor("select count(*)::int from public.trabalhadores_execucoes where situacao = 'rodando'")).toBe(1);
  }
});

it("cancelar e encerrar juntos: um estado final só, tarefa e execução de acordo", async () => {
  const e = await abrirEmpresa();
  for (let n = 0; n < RODADAS; n += 1) {
    await pool.query("update public.trabalhadores_execucoes set iniciada_em = now() - interval '2 days' where iniciada_em is not null");
    const id = await criar(e);
    const t = await reivindicarSempre();
    const [cancelar, fim] = await Promise.all([erro(mudar(e, id, "cancelar")), encerrar(t, "sem_login")]);
    if (cancelar === "passou") {
      expect(await tarefa(id)).toBe("cancelada/cancelada_pela_pessoa");
      // Se o cancelar ganhou, o encerrar já viu `parando`; se perdeu, encontrou a tarefa falhada e foi recusado.
      expect([fim, await execucoes(id)]).toEqual(["cancelada", ["cancelada/cancelada_pela_pessoa"]]);
    } else {
      expect(cancelar).toBe("trabalhadores_tarefa_encerrada");
      expect([await tarefa(id), fim]).toEqual(["falhou/sem_login", "falhou"]);
    }
  }
});

it("cancelar e reivindicar juntos: nunca roda o que foi cancelado", async () => {
  const e = await abrirEmpresa();
  for (let n = 0; n < RODADAS; n += 1) {
    await pool.query("update public.trabalhadores_execucoes set iniciada_em = now() - interval '2 days' where iniciada_em is not null");
    const id = await criar(e);
    const [, t] = await Promise.all([mudar(e, id, "cancelar"), reivindicar()]);
    expect(await execucoes(id)).toEqual([t ? "parando/cancelada_pela_pessoa" : "cancelada/cancelada_pela_pessoa"]);
    if (t) await encerrar(t);
  }
});

it("varrer e encerrar juntos com o prazo vencido: no máximo uma repetição", async () => {
  const e = await abrirEmpresa();
  for (let n = 0; n < RODADAS; n += 1) {
    await pool.query("delete from public.trabalhadores_tarefas");
    const id = await criar(e);
    const t = await reivindicarSempre();
    await vencer(t.execucao_id);
    await Promise.all([varrer(), encerrar(t, "executor_caiu"), varrer()]);
    const feitas = await execucoes(id);
    expect(["falhou/executor_caiu", "falhou/prazo_esgotado"]).toContain(feitas[0]);
    expect(feitas.slice(1)).toEqual(feitas[0] === "falhou/executor_caiu" ? ["na_fila"] : []);
  }
});

it("dois pegam item juntos: nunca o mesmo", async () => {
  const e = await abrirEmpresa();
  await criar(e);
  const t = await reivindicarSempre();
  for (let n = 0; n < RODADAS; n += 1) {
    const p = await propor(t, 4);
    await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'aprovar', $3)", [e.org, p, e.autor]);
    const pegos = await Promise.all(
      Array.from({ length: 6 }, () => valor<{ id: string } | null>("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, p])));
    const ids = pegos.flatMap((i) => (i ? [i.id] : []));
    expect([ids.length, new Set(ids).size]).toEqual([4, 4]);
    expect(await linhas("select distinct situacao, tentativas from public.trabalhadores_itens where proposta_id = $1", [p])).toEqual([
      { situacao: "aplicando", tentativas: 1 },
    ]);
  }
});

it("duas decisões juntas: vale uma", async () => {
  const e = await abrirEmpresa();
  await criar(e);
  const t = await reivindicarSempre();
  for (let n = 0; n < RODADAS; n += 1) {
    const p = await propor(t);
    const decidir = (decisao: string) =>
      erro(valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', $3, $4)", [e.org, p, decisao, e.autor]));
    expect((await Promise.all([decidir("aprovar"), decidir("rejeitar")])).sort()).toEqual(["passou", "trabalhadores_proposta_ja_decidida"]);
  }
});

it("dependências que juntas fechariam um círculo: a segunda espera a primeira e é recusada", async () => {
  const e = await abrirEmpresa();
  const [a, b] = [await criar(e), await criar(e)];
  const DEPENDER = "insert into public.trabalhadores_dependencias (organization_id, tarefa_id, depende_de_id) values ($1, $2, $3)";
  const primeira = await pool.connect();
  try {
    await primeira.query("begin");
    await primeira.query(DEPENDER, [e.org, a, b]);
    const segunda = erro(pool.query(DEPENDER, [e.org, b, a]));
    // Tempo de sobra para a segunda chegar ao banco com a primeira ainda aberta.
    await pool.query("select pg_sleep(0.5)");
    await primeira.query("commit");
    expect(await segunda).toBe("trabalhadores_dependencia_em_ciclo");
  } finally {
    primeira.release();
  }
});

it("dois agendam juntos: uma tarefa por rotina", async () => {
  const e: Empresa = await abrirEmpresa();
  for (let n = 0; n < RODADAS; n += 1) {
    const id = await valor<string>(
      `insert into public.trabalhadores_rotinas (organization_id, trabalhador_id, pedido, periodicidade, hora, fuso, criada_por)
       values ($1, $2, 'Leia', 'diaria', '08:00', 'America/Sao_Paulo', $3) returning id`, [e.org, e.trabalhador, e.autor]);
    await pool.query("update public.trabalhadores_rotinas set proxima_em = now() - interval '1 minute' where id = $1", [id]);
    await Promise.all([1, 2, 3].map(() => pool.query("select public.fn_trabalhadores_agendar('{}')")));
    expect(await valor("select count(*)::int from public.trabalhadores_tarefas where rotina_id = $1", [id])).toBe(1);
  }
});

it("excluir a empresa junto com o relógio: os dois terminam e a vaga volta", async () => {
  for (let n = 0; n < RODADAS; n += 1) {
    const e = await abrirEmpresa();
    await criar(e);
    await criar(e);
    const t = await reivindicarSempre();
    await vencer(t.execucao_id);
    const [excluir, relogio, fim] = await Promise.all([
      erro(pool.query("delete from public.organizations where id = $1", [e.org])), erro(varrer()), erro(encerrar(t, "sem_login")),
    ]);
    expect([excluir, relogio, fim]).toEqual(["passou", "passou", "passou"]);
    expect(await valor("select count(*)::int from public.trabalhadores_execucoes")).toBe(0);
  }
});
