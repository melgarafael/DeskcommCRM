import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

import { abrirEmpresa, criar, encerrar, erro, instalar, linhas, mudar, pessoa, pool, propor, reivindicarSempre, valor, type Empresa } from "./trabalhadores-apoio";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

/**
 * MÓDULO `trabalhadores`: todo texto que uma tarefa ligada a uma pessoa escreveu some com ela, seja qual for a
 * ligação e o caminho da saída. Todo texto semeado leva a MARCA; depois, ela não pode sobrar em tabela nenhuma.
 */
const MARCA = "Marca fictícia";
type Pessoa = Awaited<ReturnType<typeof pessoa>>;
let e: Empresa;
beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
  e = await abrirEmpresa();
});
afterAll(() => pool.end());

const gravar = (tabela: string, colunas: Record<string, unknown>): Promise<string> => {
  const linha = { organization_id: e.org, ...colunas };
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const j = (texto: string) => JSON.stringify({ texto });
const agenteNovo = (): Promise<string> =>
  valor("insert into public.ai_agents (organization_id, name, system_prompt) values ($1, $2, 'x') returning id", [e.org, randomUUID()]);
/** Um caso escrito à mão, que não pode piorar e foi liberado com motivo. Nenhuma conversa de origem diz de quem ele fala. */
const casoEscrito = (ensaio_id: string, pergunta: string, ordem = 9) =>
  gravar("ensaio_casos", {
    ensaio_id, ordem, pergunta, esperado: MARCA, atual: j(MARCA), candidata: j(MARCA), veredito: j(MARCA),
    contexto: JSON.stringify({ historico: [{ direction: "inbound", body: MARCA }], nao_pode_piorar: true, liberado: { por: e.autor, motivo: MARCA } }),
  });
const casosDe = async (ids: string[]) =>
  (await linhas<{ t: string }>(
    `select concat_ws('/', pergunta, esperado, contexto #>> '{liberado,motivo}', atual ->> 'texto', candidata ->> 'texto', veredito ->> 'texto') as t
       from public.trabalhadores_ensaio_casos where id = any($1) order by array_position($1, id)`, [ids])).map((l) => l.t);
const inteiro = (pergunta: string) => [pergunta, ...Array<string>(5).fill(MARCA)].join("/");
/** Quantas conexões deste banco esperam uma trava. */
const esperando = (n: number) =>
  vi.waitFor(async () =>
    expect(await valor("select count(*)::int from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toBe(n), { timeout: 10_000 });

/** Uma tarefa com texto em tudo que ela pode escrever, e uma filha dela. Nenhuma ligação com pessoa ainda. */
async function escrever(): Promise<{ mae: string; filha: string; execucao: string; proposta: string; avaliacao: string; agente: string; ensaio: string; caso: string; tabelas: string[] }> {
  const mae = await criar(e, { titulo: MARCA, pedido: MARCA, objetivo: MARCA, criterio: MARCA, assistente_conversa: { trecho: MARCA } });
  const t = await reivindicarSempre();
  const filha = await criar(e, { titulo: MARCA, pedido: MARCA, tarefa_mae_id: mae });
  // Fora da fila, para a próxima árvore ser reivindicada pela mãe dela.
  await mudar(e, filha, "pausar");
  await pool.query("update public.trabalhadores_tarefas set resumo_final = $2 where id = $1", [mae, MARCA]);
  await pool.query("update public.trabalhadores_execucoes set ponto = $2 where id = $1", [t.execucao_id, j(MARCA)]);
  await gravar("comentarios", { tarefa_id: mae, tipo: "comentario", texto: MARCA, autor: e.autor });
  await gravar("relatorios", {
    execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 1, conversas_lidas: 1, resumo: MARCA,
  });
  await gravar("entregas", { tarefa_id: mae, tipo: "texto", titulo: MARCA, resumo: MARCA, conteudo: j(MARCA) });
  const proposta = await propor(t, 1, { titulo: MARCA, justificativa: MARCA, conteudo: j(MARCA), base: j(MARCA) });
  await pool.query("update public.trabalhadores_itens set antes = $2, depois = $2, recibo = $3 where proposta_id = $1", [
    proposta, j(MARCA), JSON.stringify({ detalhe: MARCA, alvo_tipo: "outro" }),
  ]);
  await gravar("decisoes", { proposta_id: proposta, decisao: "pedir_ajuste", impressao: "x", comentario: MARCA, autor: e.autor });
  const agente = await agenteNovo();
  const ensaio = await gravar("ensaios", { tarefa_id: mae, agent_id: agente });
  const caso = await casoEscrito(ensaio, MARCA);
  const avaliacao = await gravar("avaliacoes", { tarefa_id: mae, indicador: "atendimentos", grupo_total: 1, janela_inicio: "2030-01-01", medir_em: "2030-01-08" });
  await encerrar(t, "sem_login");
  return { mae, filha, execucao: t.execucao_id, proposta, avaliacao, agente, ensaio, caso, tabelas: await comMarca(e.org) };
}
/** As tabelas do módulo em que a marca ainda aparece, nesta empresa. */
async function comMarca(org: string): Promise<string[]> {
  const tabelas = await linhas<{ t: string }>(
    `select table_name as t from information_schema.columns
      where table_schema = 'public' and table_name like 'trabalhadores\\_%' and column_name = 'organization_id' order by 1`);
  const achadas: string[] = [];
  for (const { t } of tabelas) {
    if (await valor(`select exists (select 1 from public.${t} x where organization_id = $1 and to_jsonb(x)::text like '%' || $2 || '%')`, [org, MARCA])) {
      achadas.push(t.replace("trabalhadores_", ""));
    }
  }
  return achadas;
}
const TODAS = ["comentarios", "decisoes", "ensaio_casos", "entregas", "execucoes", "itens", "propostas", "relatorios", "tarefas"];

type Escrita = Awaited<ReturnType<typeof escrever>>;
const LIGACOES: Record<string, (x: Escrita, p: Pessoa) => Promise<unknown>> = {
  "vínculo com o contato": (x, p) => gravar("vinculos", { tarefa_id: x.mae, tipo: "contato", alvo_id: p.contato }),
  "vínculo com a conversa": (x, p) => gravar("vinculos", { tarefa_id: x.mae, tipo: "conversa", alvo_id: p.conversa }),
  "vínculo da filha com o negócio": (x, p) => gravar("vinculos", { tarefa_id: x.filha, tipo: "negocio", alvo_id: p.negocio }),
  "seleção": (x, p) => gravar("selecao", { tarefa_id: x.mae, conversation_id: p.conversa, ordem: 1 }),
  "leitura": (x, p) => gravar("leituras", { execucao_id: x.execucao, conversation_id: p.conversa, inteira: true }),
  "item da proposta": (x, p) =>
    gravar("itens", { proposta_id: x.proposta, ordem: 9, alvo_tipo: "contato", alvo_id: p.contato, acao: "anotar", depois: j(MARCA) }),
  "alvo da avaliação": (x, p) => gravar("avaliacao_alvos", { avaliacao_id: x.avaliacao, contact_id: p.contato }),
  "caso do ensaio": (x, p) =>
    gravar("ensaio_casos", {
      ensaio_id: x.ensaio, ordem: 1, origem_conversation_id: p.conversa, pergunta: MARCA, contexto: j(MARCA), esperado: MARCA, atual: j(MARCA),
      candidata: j(MARCA), veredito: j(MARCA),
    }),
};
const SAIDAS: Record<string, (p: Pessoa) => Promise<unknown>> = {
  anonimizar: (p) => pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, p.contato]),
  "marcar como pessoal": (p) =>
    pool.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [p.contato, e.autor]),
  "fundir numa ficha pessoal": async (p) => {
    const outra = await pessoa(e.org);
    await pool.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [outra.contato, e.autor]);
    await pool.query("select public.fn_mesclar_contatos($1, $2, $3)", [e.org, outra.contato, [p.contato]]);
  },
  "excluir o contato": async (p) => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin; set local role authenticated");
      await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: e.autor })]);
      await cliente.query("select public.fn_apagar_contato_com_historico($1, $2)", [p.contato, e.org]);
      await cliente.query("commit");
    } finally {
      cliente.release();
    }
  },
};

describe("Trabalhadores: nenhum texto da tarefa sobrevive à pessoa", () => {
  it("controle: a semente escreve em todas as colunas de texto que a redação conhece", async () => {
    const x = await escrever();
    expect(x.tabelas).toEqual(TODAS);
    // Coluna de texto ou json nova: ou ela é semeada aqui, ou entra nesta lista por não falar de pessoa.
    const semMarca = await linhas<{ c: string }>(
      `select replace(table_name, 'trabalhadores_', '') || '.' || column_name as c from information_schema.columns
        where table_schema = 'public' and table_name like any(array[${TODAS.map((t) => `'trabalhadores_${t}'`).join(", ")}])
          and data_type in ('text', 'jsonb') order by 1`);
    const CODIGOS = [
      "comentarios.tipo", "decisoes.decisao", "decisoes.impressao", "decisoes.papel", "entregas.tipo", "execucoes.modalidade", "execucoes.modelo",
      "execucoes.motivo_falha", "execucoes.programa", "execucoes.situacao", "itens.acao", "itens.alvo_tipo", "itens.efeitos", "itens.motivo",
      "itens.situacao", "propostas.efeitos", "propostas.impressao", "propostas.operacao", "propostas.situacao", "relatorios.cobertura",
      "tarefas.mandato", "tarefas.modo_de_leitura", "tarefas.motivo", "tarefas.origem", "tarefas.prioridade", "tarefas.situacao", "tarefas.tipo",
    ];
    const SEMEADAS = [
      "comentarios.texto", "decisoes.comentario", "entregas.conteudo", "entregas.resumo", "entregas.titulo", "execucoes.ponto", "itens.antes",
      "itens.depois", "itens.recibo", "propostas.base", "propostas.conteudo", "propostas.justificativa", "propostas.titulo", "relatorios.resumo",
      "tarefas.assistente_conversa", "tarefas.criterio", "tarefas.objetivo", "tarefas.pedido", "tarefas.resumo_final", "tarefas.titulo",
      "ensaio_casos.atual", "ensaio_casos.candidata", "ensaio_casos.contexto", "ensaio_casos.esperado", "ensaio_casos.pergunta", "ensaio_casos.veredito",
    ];
    expect(semMarca.map((l) => l.c).sort()).toEqual([...CODIGOS, ...SEMEADAS].sort());
  });

  it.each(Object.keys(LIGACOES).flatMap((l) => ["anonimizar", "excluir o contato"].map((s) => [l, s] as const)))("ligada por %s: %s redige a árvore inteira, e só ela", async (ligacao, saida) => {
    const vizinha = await escrever();
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES[ligacao]!(x, p);
    await SAIDAS[saida]!(p);
    const restou = async (tarefas: string[]) =>
      (await linhas<{ titulo: string }>("select titulo from public.trabalhadores_tarefas where id = any($1)", [tarefas])).map((l) => l.titulo);
    expect(await restou([x.mae, x.filha])).toEqual(["[redigido]", "[redigido]"]);
    expect(await restou([vizinha.mae, vizinha.filha])).toEqual([MARCA, MARCA]);
    // O mesmo texto, no teste de outro agente, é outra pergunta.
    expect(await casosDe([x.caso, vizinha.caso])).toEqual(["[redigido]", inteiro(MARCA)]);
    // Some também a vizinha: o que sobrar com a marca é desta árvore.
    await pool.query("delete from public.trabalhadores_tarefas where id = $1", [vizinha.mae]);
    expect(await comMarca(e.org)).toEqual([]);
    expect(await linhas(
      `select p.situacao, p.reversivel, i.situacao as item, i.motivo, i.recibo from public.trabalhadores_propostas p
         join public.trabalhadores_itens i on i.proposta_id = p.id where p.id = $1 and i.ordem = 1`, [x.proposta])).toEqual([
      { situacao: "vencida", reversivel: false, item: "pulado", motivo: "texto_redigido", recibo: { alvo_tipo: "outro" } },
    ]);
    // O grupo da avaliação não encolhe.
    expect(await valor("select grupo_total from public.trabalhadores_avaliacoes where id = $1", [x.avaliacao])).toBe(1);
  });

  it.each(Object.keys(SAIDAS))("%s apaga o texto de todas as ligações juntas", async (saida) => {
    const x = await escrever();
    const p = await pessoa(e.org);
    for (const ligar of Object.values(LIGACOES)) await ligar(x, p);
    expect(await comMarca(e.org)).toEqual(TODAS);
    await SAIDAS[saida]!(p);
    expect(await comMarca(e.org)).toEqual([]);
  });

  it("excluir só a conversa também apaga", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["seleção"]!(x, p);
    await pool.query("delete from public.conversations where id = $1", [p.conversa]);
    expect(await comMarca(e.org)).toEqual([]);
  });

  /** A pergunta copiada para o teste de outra tarefa, que não tem nada com a pessoa, e outra pergunta desse teste. */
  async function copiada(x: Escrita) {
    const tarefa_id = await criar(e, { titulo: "Outra", pedido: "Outra" });
    const ensaio = await gravar("ensaios", { tarefa_id, agent_id: x.agente });
    return [await casoEscrito(ensaio, MARCA, 1), await casoEscrito(ensaio, "Outra pergunta", 2)];
  }
  const casosNaCopia = async (p: Pessoa) =>
    (await linhas<{ id: string }>("select r ->> 'id' as id from jsonb_array_elements(public.fn_trabalhadores_registros_da_pessoa($1, $2)) r where r ->> 'tabela' = 'ensaio_casos'",
      [e.org, p.contato])).map((l) => l.id).sort();

  it.each(Object.keys(SAIDAS))("%s alcança a pergunta de teste copiada para outra tarefa, e só ela", async (saida) => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["vínculo com o contato"]!(x, p);
    const [copia, outra] = await copiada(x);
    expect(await casosNaCopia(p)).toEqual([x.caso, copia!].sort());
    await SAIDAS[saida]!(p);
    expect(await casosDe([x.caso, copia!, outra!])).toEqual(["[redigido]", "[redigido]", inteiro("Outra pergunta")]);
  });

  /** Como o teste grava a pergunta que levou de outro: com a tarefa em que ela foi escrita. */
  const veioDe = (caso: string, tarefa: string) =>
    pool.query("update public.trabalhadores_ensaio_casos set contexto = contexto || jsonb_build_object('tarefa_de_origem', $2::text) where id = $1", [caso, tarefa]);

  it.each(Object.keys(SAIDAS))("%s de quem é da tarefa que levou a pergunta: ela fica nas duas, sem o motivo e as respostas de lá", async (saida) => {
    const x = await escrever();
    const p = await pessoa(e.org);
    const [copia, outra] = await copiada(x);
    await veioDe(copia!, x.mae);
    const levou = await valor<string>("select n.tarefa_id from public.trabalhadores_ensaios n join public.trabalhadores_ensaio_casos c on c.ensaio_id = n.id where c.id = $1", [copia]);
    await gravar("vinculos", { tarefa_id: levou, tipo: "contato", alvo_id: p.contato });
    expect(await casosNaCopia(p)).toEqual([outra]);
    await SAIDAS[saida]!(p);
    expect(await casosDe([x.caso, copia!, outra!])).toEqual([inteiro(MARCA), Array(3).fill(MARCA).join("/"), "[redigido]"]);
    expect(await valor("select candidata from public.trabalhadores_ensaio_casos where id = $1", [copia])).toMatchObject({ texto: null, apagada: true });
    // Segue liberada.
    expect(await valor("select contexto -> 'liberado' ->> 'por' from public.trabalhadores_ensaio_casos where id = $1", [copia])).toBe(e.autor);
  });

  it("a pergunta que fica: a liberação gravada na hora da saída perde o motivo, e o que não foi comparado fica sem resposta", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    const [copia, outra] = await copiada(x);
    await veioDe(copia!, x.mae);
    await veioDe(outra!, x.mae);
    const levou = await valor<string>("select n.tarefa_id from public.trabalhadores_ensaios n join public.trabalhadores_ensaio_casos c on c.ensaio_id = n.id where c.id = $1", [copia]);
    await gravar("vinculos", { tarefa_id: levou, tipo: "contato", alvo_id: p.contato });
    await pool.query("update public.trabalhadores_ensaio_casos set contexto = contexto - 'liberado' where id = $1", [copia]);
    await pool.query("update public.trabalhadores_ensaio_casos set veredito = null, candidata = null where id = $1", [outra]);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("update public.trabalhadores_ensaio_casos set contexto = contexto || jsonb_build_object('liberado', jsonb_build_object('por', $2::text, 'motivo', $3::text)) where id = $1", [copia, e.autor, MARCA]);
      const saida = SAIDAS.anonimizar!(p);
      await esperando(1);
      await c.query("commit");
      await saida;
    } finally {
      c.release();
    }
    expect(await valor("select contexto -> 'liberado' from public.trabalhadores_ensaio_casos where id = $1", [copia])).toEqual({ por: e.autor });
    const parada = { situacao: "falhou", codigo: "tarefa_cancelada", texto: null, acoes: [] };
    expect(await linhas("select atual, candidata, veredito, redigido_em from public.trabalhadores_ensaio_casos where id = $1", [outra])).toMatchObject([
      { atual: parada, candidata: parada, veredito: null, redigido_em: null },
    ]);
  });

  it.each(Object.keys(SAIDAS))("%s de quem é da tarefa de origem: a cópia sai de todo teste, mesmo sem a original", async (saida) => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["vínculo com o contato"]!(x, p);
    const [copia, outra] = await copiada(x);
    await veioDe(copia!, x.mae);
    await pool.query("delete from public.trabalhadores_ensaios where id = $1", [x.ensaio]);
    await SAIDAS[saida]!(p);
    expect(await casosDe([copia!, outra!])).toEqual(["[redigido]", inteiro("Outra pergunta")]);
  });

  it("o caso do teste ligado só pela proposta também sai", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["vínculo com o contato"]!(x, p);
    const caso = await casoEscrito(await gravar("ensaios", { proposta_id: x.proposta, agent_id: await agenteNovo() }), MARCA);
    await SAIDAS.anonimizar!(p);
    expect(await casosDe([caso])).toEqual(["[redigido]"]);
  });

  it.each([["com", "[redigido]"], ["sem", inteiro(MARCA)]])("prazo de guarda: a tarefa %s pessoa sai, e a pergunta copiada dela fica %s", async (com, restou) => {
    const x = await escrever();
    if (com === "com") await LIGACOES["vínculo com o contato"]!(x, await pessoa(e.org));
    const [copia, outra] = await copiada(x);
    await pool.query("update public.trabalhadores_tarefas set created_at = now() - interval '400 days' where raiz_id = $1", [x.mae]);
    // Só conta as raízes e filhas vencidas: a árvore de `escrever`.
    expect(await valor("select public.fn_expurgar_trabalhadores_vencidos(365, 1000)")).toBeGreaterThan(0);
    expect(await valor("select count(*)::int from public.trabalhadores_tarefas where raiz_id = $1", [x.mae])).toBe(0);
    expect(await casosDe([copia!, outra!])).toEqual([restou, inteiro("Outra pergunta")]);
  });

  it("a pergunta que está sendo copiada na hora em que a pessoa sai também sai", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["vínculo com o contato"]!(x, p);
    const tarefa_id = await criar(e, { titulo: "Outra", pedido: "Outra" });
    const c = await pool.connect();
    try {
      await c.query("begin");
      // Quem copia segura a original até gravar.
      await c.query("select 1 from public.trabalhadores_ensaio_casos where id = $1 for share", [x.caso]);
      const saida = SAIDAS.anonimizar!(p);
      await esperando(1);
      const { rows } = await c.query("insert into public.trabalhadores_ensaios (organization_id, tarefa_id, agent_id) values ($1, $2, $3) returning id", [
        e.org, tarefa_id, x.agente]);
      await c.query(
        `insert into public.trabalhadores_ensaio_casos (organization_id, ensaio_id, ordem, pergunta, esperado, contexto)
         select organization_id, $2, 1, pergunta, esperado, contexto - 'liberado' from public.trabalhadores_ensaio_casos where id = $1`, [x.caso, rows[0].id]);
      await c.query("commit");
      await saida;
    } finally {
      c.release();
    }
    expect(await comMarca(e.org)).toEqual([]);
  });

  it("procurar as perguntas da pessoa não custa mais por haver mais perguntas na empresa", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await LIGACOES["vínculo com o contato"]!(x, p);
    const consultas: Array<[string, unknown[]]> = [
      ["select public.fn_trabalhadores_redigir_casos($1, '{}'::uuid[], array[$2]::uuid[])", [e.org, x.mae]],
      ["select public.fn_trabalhadores_registros_da_pessoa($1, $2)", [e.org, p.contato]],
      ["select public.fn_trabalhadores_refazer_limpeza()", []],
    ];
    /** Quantas vezes cada uma procura, sem deixar rastro. */
    const buscas = async () => {
      const total: number[] = [];
      const c = await pool.connect();
      try {
        for (const [texto, valores] of consultas) {
          await c.query("begin");
          // Sem índice, que esconderia a conta feita por linha enquanto a tabela é pequena.
          await c.query("set local track_functions = 'all'; set local enable_indexscan = off; set local enable_bitmapscan = off");
          // A conexão guarda a contagem de uma transação para a outra.
          const contadas = async () =>
            (await c.query<{ calls: number }>("select calls::int from pg_stat_xact_user_functions where funcname = 'fn_trabalhadores_casos'")).rows[0]?.calls ?? 0;
          const antes = await contadas();
          await c.query(texto, valores);
          total.push((await contadas()) - antes);
          await c.query("rollback");
        }
      } finally {
        c.release();
      }
      return total;
    };
    await SAIDAS.anonimizar!(p);
    const antes = await buscas();
    expect(antes.slice(0, 2)).toEqual([2, 1]);
    expect(antes[2]).toBeGreaterThan(0);
    const ensaio = await gravar("ensaios", { tarefa_id: await criar(e, { titulo: "Outra", pedido: "Outra" }), agent_id: x.agente });
    for (let ordem = 1; ordem <= 6; ordem += 1) await casoEscrito(ensaio, `Pergunta ${ordem}`, ordem);
    expect(await buscas()).toEqual(antes);
  });

  it("contato pessoal, anonimizado ou grupo não entra mais em nada", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    await SAIDAS["marcar como pessoal"]!(p);
    for (const [ligacao, ligar] of Object.entries(LIGACOES)) {
      expect([ligacao, await erro(ligar(x, p))]).toEqual([ligacao, "trabalhadores_alvo_fora"]);
    }
  });

  it("a prova só cita mensagem lida nesta tarefa", async () => {
    const x = await escrever();
    const p = await pessoa(e.org);
    const outra = await pessoa(e.org);
    const mensagem = (de: Pessoa, quando: string) =>
      valor<string>(
        `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, created_at)
         values ($1, $2, $3, $4, 'text', 'inbound', $5) returning id`, [e.org, de.conversa, de.canal, de.contato, quando]);
    const [antes, lida, depois, alheia] = [
      await mensagem(p, "2030-01-01T10:00Z"), await mensagem(p, "2030-01-01T11:00Z"), await mensagem(p, "2030-01-01T12:00Z"),
      await mensagem(outra, "2030-01-01T11:00Z"),
    ];
    await gravar("leituras", { execucao_id: x.execucao, conversation_id: p.conversa, inteira: false, mensagens: 1, primeira_id: lida, ultima_id: lida });
    const relatorio = await valor("select id from public.trabalhadores_relatorios where execucao_id = $1", [x.execucao]);
    const achado = await gravar("achados", { relatorio_id: relatorio, ordem: 1, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA });
    const provar = (message_id: string, conversation_id = p.conversa) => erro(gravar("provas", { achado_id: achado, conversation_id, message_id }));
    expect(await provar(antes)).toBe("trabalhadores_prova_nao_lida");
    expect(await provar(depois)).toBe("trabalhadores_prova_nao_lida");
    expect(await provar(alheia)).toBe("trabalhadores_prova_nao_lida");
    expect(await provar(alheia, outra.conversa)).toBe("trabalhadores_prova_nao_lida");
    expect(await provar(lida)).toBe("passou");
    expect(await provar(lida)).toContain("trabalhadores_provas_mensagem_uma_vez");
  });

  it("a cópia da pessoa conhece os mesmos registros, e o arquivo dela não leva nenhum", async () => {
    await escrever();
    const x = await escrever();
    const p = await pessoa(e.org);
    const coletar = async () => {
      vi.mocked(createAdminClient).mockReturnValue(clienteSqlDoColetor(pool) as never);
      return collectExportData({ organizationId: e.org, requestId: randomUUID(), contactId: p.contato, externalCustomerId: null });
    };
    expect((await coletar()).trabalhadores_registros).toEqual([]);
    for (const [ligacao, ligar] of Object.entries(LIGACOES)) {
      await ligar(x, p);
      const dados = await coletar();
      const registros = dados.trabalhadores_registros ?? [];
      expect([ligacao, registros.filter((r) => r.tabela === "tarefas").map((r) => r.id).sort()]).toEqual([ligacao, [x.mae, x.filha].sort()]);
      expect(copiaDoTitular(dados, "BR")).not.toHaveProperty("trabalhadores_registros");
      if (ligacao === "caso do ensaio") expect([...new Set(registros.map((r) => r.tabela))].sort()).toEqual(TODAS);
      else for (const t of ["vinculos", "selecao", "leituras", "avaliacao_alvos"]) await pool.query(`delete from public.trabalhadores_${t} where organization_id = $1`, [e.org]);
      if (ligacao === "item da proposta") await pool.query("delete from public.trabalhadores_itens where organization_id = $1 and ordem = 9", [e.org]);
    }
  });
});
