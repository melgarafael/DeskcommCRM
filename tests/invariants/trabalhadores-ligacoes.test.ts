import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

import {
  abrirEmpresa, criar, encerrar, entregar, erro, instalar, pessoa, pool, propor, reivindicarSempre, tarefa, valor, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

/**
 * MÓDULO `trabalhadores`: quem está ligado à pessoa, e por qual motivo. Só o que é dela some; a rotina e a análise dos
 * outros clientes ficam. A redação e a cópia do titular usam a mesma regra. Só dados fictícios.
 */
beforeAll(async () => {
  await instalar();
});
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const MARCA = "Marca fictícia";
const gravar = (tabela: string, linha: Record<string, unknown>): Promise<string> => {
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const campo = <T = string>(tabela: string, coluna: string, id: string) =>
  valor<T>(`select ${coluna} from public.trabalhadores_${tabela} where id = $1`, [id]);
const anonimizar = (e: Empresa, contato: string) =>
  pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, contato]);
const ler = (e: Empresa, t: Trabalho, conversa: string) =>
  gravar("leituras", { organization_id: e.org, execucao_id: t.execucao_id, conversation_id: conversa, inteira: true });
const contato = (alvo_id: string) => ({ vinculos: [{ tipo: "contato", alvo_id }] });
/** A próxima da fila lê o que se pedir, entrega e termina. */
async function executar(e: Empresa, conversa?: string): Promise<Trabalho> {
  const t = await reivindicarSempre();
  if (conversa) await ler(e, t, conversa);
  await entregar(t);
  await encerrar(t);
  return t;
}
async function relatar(e: Empresa, t: Trabalho, conversas: string[]): Promise<string[]> {
  const relatorio_id = await gravar("relatorios", {
    organization_id: e.org, execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 2, conversas_lidas: 2,
  });
  const achados: string[] = [];
  for (const [n, conversation_id] of conversas.entries()) {
    const achado_id = await gravar("achados", { organization_id: e.org, relatorio_id, ordem: n + 1, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA });
    await gravar("provas", { organization_id: e.org, achado_id, conversation_id });
    achados.push(achado_id);
  }
  return achados;
}
async function rotinaDe(e: Empresa, tarefa_de_origem_id: string) {
  const rotina = await gravar("rotinas", {
    organization_id: e.org, trabalhador_id: e.trabalhador, titulo: MARCA, pedido: MARCA, gatilho: "evento", evento: "negocio_parado",
    criada_por: e.autor, tarefa_de_origem_id,
  });
  const disparar = async (vinculos: object[] = []) =>
    (await valor<{ tarefa_id: string }>("select public.fn_trabalhadores_disparar($1, $2, $3, $4, 1)", [e.org, rotina, randomUUID(), JSON.stringify(vinculos)])).tarefa_id;
  return { rotina, disparar };
}
const entregue = (id: string) => valor<string>("select titulo from public.trabalhadores_entregas where tarefa_id = $1", [id]);
async function daCopia(e: Empresa, contactId: string, tabela: string): Promise<string[]> {
  vi.mocked(createAdminClient).mockReturnValue(clienteSqlDoColetor(pool) as never);
  const dados = await collectExportData({ organizationId: e.org, requestId: randomUUID(), contactId, externalCustomerId: null });
  return (dados.trabalhadores_registros ?? []).filter((r) => r.tabela === tabela).map((r) => r.id).sort();
}

describe("Trabalhadores: a rotina e a pessoa", () => {
  it("a origem só leu a pessoa: a rotina segue, e das tarefas dela só sai a que também a leu", async () => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    const origem = await criar(e, { pedido: MARCA });
    await executar(e, p.conversa);
    const { rotina, disparar } = await rotinaDe(e, origem);
    const deOutra = await disparar();
    await executar(e, outra.conversa);
    const dela = await disparar();
    await executar(e, p.conversa);
    await anonimizar(e, p.contato);
    expect([await campo("rotinas", "pedido", rotina), await campo("rotinas", "situacao", rotina)]).toEqual([MARCA, "ativa"]);
    expect([await campo("tarefas", "pedido", deOutra), await entregue(deOutra)]).toEqual([MARCA, "Entrega fictícia"]);
    expect([await entregue(origem), await entregue(dela)]).toEqual(["[redigido]", "[redigido]"]);
  });

  it("a pessoa entrou pelo pedido: a rotina para, as cópias do pedido saem, e o que as tarefas entregaram fica", async () => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    const origem = await criar(e, { pedido: MARCA, ...contato(p.contato) });
    await executar(e);
    const { rotina, disparar } = await rotinaDe(e, origem);
    const pronta = await disparar();
    await executar(e, outra.conversa);
    // A cópia da cópia.
    const segunda = await rotinaDe(e, pronta);
    const naFila = await segunda.disparar();
    expect(await daCopia(e, p.contato, "tarefas")).toEqual([origem, pronta, naFila].sort());
    expect(await daCopia(e, p.contato, "rotinas")).toEqual([rotina, segunda.rotina].sort());
    await anonimizar(e, p.contato);
    for (const r of [rotina, segunda.rotina]) {
      expect([await campo("rotinas", "pedido", r), await campo("rotinas", "motivo_pausa", r)]).toEqual(["[redigido]", "texto_redigido"]);
    }
    expect([await campo("tarefas", "pedido", pronta), await entregue(pronta), await tarefa(pronta)]).toEqual(["[redigido]", "Entrega fictícia", "concluida"]);
    expect([await campo("tarefas", "pedido", naFila), await tarefa(naFila)]).toEqual(["[redigido]", "cancelada/texto_redigido"]);
  });

  it("o alvo de um disparo não apaga a rotina, nem a rotina copiada daquela tarefa", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const { rotina, disparar } = await rotinaDe(e, await criar(e, { pedido: MARCA }));
    await executar(e);
    const id = await disparar([{ tipo: "contato", alvo_id: p.contato }]);
    await executar(e);
    const copiada = await rotinaDe(e, id);
    await anonimizar(e, p.contato);
    expect([await campo("tarefas", "pedido", id), await campo("rotinas", "pedido", rotina), await campo("rotinas", "pedido", copiada.rotina)])
      .toEqual(["[redigido]", MARCA, MARCA]);
  });
});

describe("Trabalhadores: o achado de outro cliente", () => {
  it("a gestão ainda pode ignorá-lo com motivo; o da pessoa que saiu, não", async () => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    await criar(e);
    const t = await reivindicarSempre();
    const [dela, deOutra] = await relatar(e, t, [p.conversa, outra.conversa]);
    await entregar(t);
    await encerrar(t);
    await anonimizar(e, p.contato);
    const ignorar = (id: string) =>
      erro(pool.query("update public.trabalhadores_achados set situacao = 'ignorado', motivo_ignorado = 'Já resolvido' where id = $1", [id]));
    expect([await ignorar(deOutra!), await ignorar(dela!)]).toEqual(["passou", "trabalhadores_tarefa_redigida"]);
    expect([await campo("achados", "titulo", deOutra!), await campo("achados", "titulo", dela!)]).toEqual([MARCA, "[redigido]"]);
    expect(await erro(pool.query("update public.trabalhadores_achados set explicacao = 'x' where id = $1", [deOutra]))).toBe("trabalhadores_tarefa_redigida");
  });
});

describe("Trabalhadores: quem recebeu a entrega de uma tarefa ligada à pessoa", () => {
  it("perde o texto sozinha, em cadeia; quem ainda não rodou mantém o pedido", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const leu = await criar(e, { pedido: MARCA });
    const recebeu = await criar(e, { pedido: MARCA, depende_de: [leu] });
    const depois = await criar(e, { pedido: MARCA, depende_de: [recebeu] });
    const parada = await criar(e, { pedido: MARCA, depende_de: [depois] });
    await executar(e, p.conversa);
    const t = await reivindicarSempre();
    expect(t.tarefa_id).toBe(recebeu);
    const filha = await criar(e, { pedido: MARCA, tarefa_mae_id: recebeu, execucao_mae_id: t.execucao_id });
    await entregar(t);
    await encerrar(t);
    await executar(e);
    await executar(e);
    // `depois` roda, e a pessoa sai antes de ela terminar.
    const u = await reivindicarSempre();
    expect(u.tarefa_id).toBe(depois);
    await entregar(u);
    expect(await daCopia(e, p.contato, "tarefas")).toEqual([leu, recebeu, filha, depois].sort());
    await anonimizar(e, p.contato);
    expect(await Promise.all([leu, recebeu, depois, filha, parada].map((id) => campo("tarefas", "pedido", id))))
      .toEqual(["[redigido]", "[redigido]", "[redigido]", "[redigido]", MARCA]);
    expect([await entregue(recebeu), await entregue(depois), await entregue(filha)]).toEqual(["[redigido]", "[redigido]", "[redigido]"]);
    expect([await tarefa(depois), await tarefa(parada)]).toEqual(["cancelada/texto_redigido", "bloqueada/dependencia_falhou"]);
  });
});

describe("Trabalhadores: o que a redação encontra pela metade", () => {
  it("item com texto numa proposta já redigida também é limpo", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await criar(e, contato(p.contato));
    const proposta = await propor(await reivindicarSempre());
    // Como ficaria se o item tivesse entrado no meio de uma redação antiga.
    await pool.query("update public.trabalhadores_propostas set redigido_em = now() where id = $1", [proposta]);
    await anonimizar(e, p.contato);
    expect(await valor("select concat_ws('/', situacao, motivo, antes, depois) from public.trabalhadores_itens where proposta_id = $1", [proposta]))
      .toBe("pulado/texto_redigido");
  });
});

describe("Trabalhadores: o negócio que mudou de pessoa", () => {
  it("não ganha vínculo novo: o limite de alvos da rotina continua o mesmo", async () => {
    const e = await abrirEmpresa();
    const [a, b, nova] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    const { rotina, disparar } = await rotinaDe(e, await criar(e));
    await executar(e);
    await pool.query("update public.trabalhadores_rotinas set max_alvos = 2 where id = $1", [rotina]);
    const id = await disparar([{ tipo: "negocio", alvo_id: a.negocio }]);
    await pool.query("update public.crm_leads set contact_id = $2 where id = $1", [a.negocio, nova.contato]);
    expect(await disparar([{ tipo: "negocio", alvo_id: b.negocio }])).toBe(id);
    expect(await valor("select count(*)::int from public.trabalhadores_vinculos where tarefa_id = $1", [id])).toBe(2);
  });

  it("a anotação de quem ele era sai quando nada mais fala dele", async () => {
    const e = await abrirEmpresa();
    const [ligado, solto] = [await pessoa(e.org), await pessoa(e.org)];
    await criar(e, { vinculos: [{ tipo: "negocio", alvo_id: ligado.negocio }] });
    await pool.query("delete from public.crm_leads where id = any($1)", [[ligado.negocio, solto.negocio]]);
    const anotados = () => valor<string[]>("select array_agg(lead_id::text) from public.trabalhadores_negocios_anteriores where organization_id = $1", [e.org]);
    expect((await anotados()).sort()).toEqual([ligado.negocio, solto.negocio].sort());
    await pool.query("update public.trabalhadores_negocios_anteriores set created_at = now() - interval '2 days' where organization_id = $1", [e.org]);
    await pool.query("select public.fn_expurgar_trabalhadores_vencidos(365, 1000)");
    expect(await anotados()).toEqual([ligado.negocio]);
  });
});

describe("Trabalhadores: sem travar ninguém", () => {
  const VOLTAS = 25;
  it("negócios em lote saem ou mudam de pessoa enquanto a pessoa deles é anonimizada", async () => {
    const e = await abrirEmpresa();
    for (let n = 0; n < VOLTAS; n += 1) {
      const [p, q] = [await pessoa(e.org), await pessoa(e.org)];
      const ids = [await criar(e, { vinculos: [{ tipo: "negocio", alvo_id: p.negocio }] }), await criar(e, { vinculos: [{ tipo: "negocio", alvo_id: q.negocio }] })];
      const mexer = n % 2 === 0
        ? pool.query("delete from public.crm_leads where id = any($1)", [[p.negocio, q.negocio]])
        : pool.query("update public.crm_leads set contact_id = $2 where id = any($1)", [[p.negocio, q.negocio], (await pessoa(e.org)).contato]);
      expect(await Promise.all([erro(mexer), erro(anonimizar(e, p.contato)), erro(anonimizar(e, q.contato))])).toEqual(["passou", "passou", "passou"]);
      expect(await Promise.all(ids.map((id) => campo("tarefas", "pedido", id)))).toEqual(["[redigido]", "[redigido]"]);
      await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [e.org]);
    }
  });

  it("negócio já apagado e ainda não confirmado: a anonimização não fica presa nele", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "negocio", alvo_id: p.negocio }] });
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("delete from public.crm_leads where id = $1", [p.negocio]);
      // Quem apaga o negócio não segura a tarefa.
      expect(await erro(pool.query("select 1 from public.trabalhadores_tarefas where id = $1 for update nowait", [id]))).toBe("passou");
      await c.query("commit");
    } finally {
      await c.query("rollback");
      c.release();
    }
    await anonimizar(e, p.contato);
    expect(await campo("tarefas", "pedido", id)).toBe("[redigido]");
  });

  it("texto corrigido no instante da redação: os dois terminam, e nenhum texto sobra", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, contato(p.contato));
    const t = await reivindicarSempre();
    await entregar(t);
    const relatorio = await gravar("relatorios", {
      organization_id: e.org, execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 1, conversas_lidas: 1,
    });
    // A alteração trava a linha antes de conferir o texto; a redação já segura a tarefa e espera por ela.
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select 1 from public.trabalhadores_entregas where tarefa_id = $1 for no key update", [id]);
      await c.query("select 1 from public.trabalhadores_relatorios where id = $1 for no key update", [relatorio]);
      const saida = erro(anonimizar(e, p.contato));
      await pool.query("select pg_sleep(0.4)");
      expect(await erro(c.query("update public.trabalhadores_entregas set titulo = $2 where tarefa_id = $1", [id, MARCA]))).toBe("passou");
      expect(await erro(c.query("update public.trabalhadores_relatorios set resumo = $2 where id = $1", [relatorio, MARCA]))).toBe("passou");
      await c.query("commit");
      expect(await saida).toBe("passou");
    } finally {
      await c.query("rollback");
      c.release();
    }
    expect([await entregue(id), await campo("relatorios", "resumo", relatorio)]).toEqual(["[redigido]", "[redigido]"]);
  });
});
