import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

import { afterAll, beforeAll, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { abrirEmpresa, criar, encerrar, entregar, pessoa, pool, reivindicarSempre, valor } from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: quem já tinha as nove tabelas da 9842, com linhas, chega ao mesmo lugar de quem instala agora. */
const migration = (final: string) =>
  readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith(final))}`, "utf8");
const FORMA_NOVA = migration("_trabalhadores_v2.sql") + migration("_trabalhadores_espera_e_analise_completa.sql") + migration("_trabalhadores_volta_com_o_teste.sql");
const id = (n: number) => `7ab30000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const json = (consulta: string) => JSON.parse(lastLine(sql(`select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (${consulta}) x;`))) as unknown[];

/** Tabelas, colunas, regras, índices, gatilhos, políticas e privilégios do módulo, sem a ordem física das colunas. */
const estrutura = () =>
  json(`
    select 'coluna' as tipo, table_name || '.' || column_name as nome, concat_ws('|', udt_name, is_nullable, column_default) as texto
      from information_schema.columns where table_schema = 'public' and table_name like 'trabalhadores\\_%'
    union all select 'regra', conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) from pg_constraint
     where conrelid::regclass::text like 'trabalhadores\\_%'
    union all select 'indice', indexname, indexdef from pg_indexes where schemaname = 'public' and tablename like 'trabalhadores\\_%'
    union all select 'gatilho', tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) from pg_trigger
     where not tgisinternal and tgrelid::regclass::text like 'trabalhadores\\_%'
    union all select 'politica', tablename || '.' || policyname, concat_ws('|', permissive, roles::text, cmd, qual, with_check) from pg_policies
     where tablename like 'trabalhadores\\_%'
    union all select 'privilegio', oid::regclass::text, relacl::text || relrowsecurity || relforcerowsecurity from pg_class
     where relkind = 'r' and oid::regclass::text like 'trabalhadores\\_%'
    order by 1, 2, 3`);

let atualizada: unknown[];
beforeAll(() => {
  sql(`
    ${migration("_trabalhadores_base.sql")}
    select public.fn_trabalhadores_provisionar();
    insert into public.modulos_instalados (modulo) values ('trabalhadores');
    insert into auth.users (id, email) values ('${id(2)}', 'dona@trabalhadores.invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${id(1)}', 'atualizacao', 'Empresa', 'Empresa');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${id(2)}', '${id(1)}', 'admin', now());
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ('${id(3)}', '${id(1)}', 'c', '\\x00');
    insert into public.contacts (id, organization_id, display_name) values ('${id(4)}', '${id(1)}', 'Contato fictício');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id) values ('${id(5)}', '${id(1)}', '${id(4)}', '${id(3)}');
    insert into public.trabalhadores_equipe (organization_id, id, nome, papel) values ('${id(1)}', '${id(6)}', 'Ana', 'analista');
    insert into public.trabalhadores_rotinas (organization_id, id, trabalhador_id, pedido, periodicidade, dia_semana, hora, fuso, criada_por)
      values ('${id(1)}', '${id(7)}', '${id(6)}', 'Leia a semana', 'semanal', 1, '08:00', 'America/Sao_Paulo', '${id(2)}');
    insert into public.trabalhadores_tarefas (organization_id, id, trabalhador_id, rotina_id, pedido, periodo_inicio, periodo_fim, situacao, criada_por)
      select '${id(1)}', ('7ab30000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${id(6)}', '${id(7)}', 'Pedido fictício ' || n, '2030-01-01',
             '2030-01-02', case n when 12 then 'concluida' else 'aberta' end, '${id(2)}' from generate_series(10, 14) n;
    -- 10: a repetição na fila. 11: ficou "rodando" e com outra aberta depois. 12: concluída, com relatório.
    -- 13: só tinha a que "rodava". 14: aberta sem execução nenhuma.
    insert into public.trabalhadores_execucoes (organization_id, id, tarefa_id, tentativa, situacao, motivo_falha) values
      ('${id(1)}', '${id(20)}', '${id(10)}', 1, 'falhou', 'codigo_antigo'),
      ('${id(1)}', '${id(21)}', '${id(10)}', 2, 'na_fila', null),
      ('${id(1)}', '${id(22)}', '${id(11)}', 1, 'na_fila', null),
      ('${id(1)}', '${id(23)}', '${id(11)}', 2, 'na_fila', null),
      ('${id(1)}', '${id(25)}', '${id(12)}', 1, 'rodando', null),
      ('${id(1)}', '${id(24)}', '${id(12)}', 2, 'concluida', null),
      ('${id(1)}', '${id(26)}', '${id(13)}', 1, 'rodando', null);
    insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) values ('${id(1)}', '${id(24)}', '${id(5)}', true);
    insert into public.trabalhadores_relatorios (organization_id, id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
      values ('${id(1)}', '${id(30)}', '${id(24)}', '2030-01-01', '2030-01-02', 1, 1);
    insert into public.trabalhadores_achados (organization_id, id, relatorio_id, ordem, categoria, titulo, explicacao)
      values ('${id(1)}', '${id(31)}', '${id(30)}', 1, 'motivo_de_perda', 'Título fictício', 'Explicação fictícia');
    insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id) values ('${id(1)}', '${id(31)}', '${id(5)}');
    insert into public.trabalhadores_correcoes (organization_id, achado_id, confere, autor) values ('${id(1)}', '${id(31)}', true, '${id(2)}');
  `);
  // Controle: é mesmo a forma antiga.
  expect(sql("select count(*) from pg_tables where tablename like 'trabalhadores\\_%';")).toBe("9");
  sql(FORMA_NOVA);
  atualizada = estrutura();
}, 120_000);

it("as linhas antigas ficam, com o que a forma nova pede", () => {
  expect(json("select nome, funcoes, programa, modalidade, autonomia, revisao from public.trabalhadores_equipe")).toEqual([
    { nome: "Ana", funcoes: ["analista"], programa: "claude_code", modalidade: "conta", autonomia: 2, revisao: 1 },
  ]);
  expect(json("select numero, conteudo ->> 'nome' as nome from public.trabalhadores_equipe_revisoes")).toEqual([{ numero: 1, nome: "Ana" }]);
  expect(json("select titulo, situacao, raiz_id = id as raiz, encerrada_em is not null as encerrada, tipo from public.trabalhadores_tarefas order by id")).toEqual([
    { titulo: "Pedido fictício 10", situacao: "na_fila", raiz: true, encerrada: false, tipo: "investigar" },
    { titulo: "Pedido fictício 11", situacao: "na_fila", raiz: true, encerrada: false, tipo: "investigar" },
    { titulo: "Pedido fictício 12", situacao: "concluida", raiz: true, encerrada: true, tipo: "investigar" },
    { titulo: "Pedido fictício 13", situacao: "na_fila", raiz: true, encerrada: false, tipo: "investigar" },
    { titulo: "Pedido fictício 14", situacao: "na_fila", raiz: true, encerrada: false, tipo: "investigar" },
  ]);
  expect(json("select right(id::text, 2) as id, situacao, motivo_falha as motivo, autor is not null as autor from public.trabalhadores_execucoes where tarefa_id <= '" + id(12) + "' order by id")).toEqual([
    { id: "20", situacao: "falhou", motivo: "erro_do_programa", autor: false },
    { id: "21", situacao: "na_fila", motivo: null, autor: true },
    { id: "22", situacao: "cancelada", motivo: null, autor: true },
    { id: "23", situacao: "na_fila", motivo: null, autor: true },
    { id: "24", situacao: "concluida", motivo: null, autor: false },
    { id: "25", situacao: "falhou", motivo: "executor_caiu", autor: false },
  ]);
  // Toda tarefa na fila tem quem a rode: sem isso ela esperaria para sempre.
  expect(json(`select right(tarefa_id::text, 2) as tarefa, tentativa, situacao, motivo_falha as motivo, autor is not null as autor,
    continua_de = '${id(26)}' as continua from public.trabalhadores_execucoes where tarefa_id > '${id(12)}' order by 1, 2`)).toEqual([
    { tarefa: "13", tentativa: 1, situacao: "falhou", motivo: "executor_caiu", autor: false, continua: null },
    { tarefa: "13", tentativa: 2, situacao: "na_fila", motivo: null, autor: true, continua: true },
    { tarefa: "14", tentativa: 1, situacao: "na_fila", motivo: null, autor: true, continua: null },
  ]);
  expect(json("select gatilho, periodicidade, proxima_em > now() as adiante from public.trabalhadores_rotinas")).toEqual([
    { gatilho: "horario", periodicidade: "semanal", adiante: true },
  ]);
  expect(json("select a.titulo, a.situacao, p.conversation_id is not null as prova, c.confere from public.trabalhadores_achados a, public.trabalhadores_provas p, public.trabalhadores_correcoes c"))
    .toEqual([{ titulo: "Título fictício", situacao: "novo", prova: true, confere: true }]);
});

it("aplicar de novo não muda linha nem estrutura", () => {
  const linhas = () =>
    json(`select t.*, (select jsonb_agg(to_jsonb(e) order by e.id) from public.trabalhadores_execucoes e where e.tarefa_id = t.id) as execucoes,
      (select count(*) from public.trabalhadores_equipe_revisoes) as revisoes, (select max(proxima_em) from public.trabalhadores_rotinas) as proxima
      from public.trabalhadores_tarefas t order by id`);
  const antes = linhas();
  sql(FORMA_NOVA);
  expect(linhas()).toEqual(antes);
  expect(estrutura()).toEqual(atualizada);
});

it("banco que já tinha o módulo ganha as colunas da leitura contínua, sem perder tarefa nem deixar a função antiga", () => {
  const tarefas = () => json("select to_jsonb(t) - 'procurou_desde' - 'leitura_anterior_em' as t from public.trabalhadores_tarefas t order by id");
  const funcoes = () => json("select oid::regprocedure::text as f from pg_proc where proname = 'fn_trabalhadores_gravar_selecao'");
  const [antes, atual] = [tarefas(), funcoes()];
  sql(`alter table public.trabalhadores_tarefas drop column procurou_desde, drop column leitura_anterior_em;
    create function public.fn_trabalhadores_gravar_selecao(uuid, uuid, jsonb, timestamptz, timestamptz, timestamptz, text) returns void language sql as '';`);
  expect(funcoes()).toHaveLength(2);
  sql(FORMA_NOVA);
  expect(tarefas()).toEqual(antes);
  expect(funcoes()).toEqual(atual);
  expect(estrutura()).toEqual(atualizada);
});

it("a fila antiga anda na forma nova", () => {
  sql(`update public.organizations set settings = '{"trabalhadores": {"ativa": true}}' where id = '${id(1)}';
    update public.trabalhadores_equipe set programa = 'simulado', modalidade = 'simulada';`);
  expect(lastLine(sql("select public.fn_trabalhadores_reivindicar('simulado', 'simulada') ->> 'execucao_id';"))).toBe(id(21));
});

it("chega à mesma estrutura de uma instalação nova", () => {
  sql(`
    do $limpar$ declare t text; begin
      for t in select tablename from pg_tables where schemaname = 'public' and tablename like 'trabalhadores\\_%' loop
        execute format('drop table public.%I cascade', t);
      end loop;
    end $limpar$;
    select public.fn_trabalhadores_provisionar();
  `);
  const nova = estrutura();
  expect(nova.length).toBeGreaterThan(300);
  expect(atualizada).toEqual(nova);
});

afterAll(() => pool.end());

/** O arquivo que o servidor do cliente aplica ao voltar: sai da própria versão publicada, e não fica copiado aqui. */
function baselineDa(versao: string): string {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  try {
    return git("show", `${versao}:supabase/baseline.sql`);
  } catch {
    // Cópia rasa ou de um fork: as versões estão no repositório do projeto.
    git("fetch", "-q", "--no-tags", "--depth", "1", "https://github.com/melgarafael/DeskcommCRM.git", `refs/tags/${versao}`);
    return git("show", "FETCH_HEAD:supabase/baseline.sql");
  }
}
/** Como o update.sh: segue depois de cada erro. Devolve os que ele não considera benignos. */
function aplicarComoOUpdate(baseline: string): string[] {
  const { status, stderr } = spawnSync(
    "docker", ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-q", "-f", "-"],
    { input: baseline, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "ignore", "pipe"] },
  );
  expect(status).toBe(0);
  const benignos = /BASELINE_ERROS_BENIGNOS='([^']+)'/.exec(readFileSync("hostgator-setup-kit/_common.sh", "utf8"))![1]!;
  return stderr.split("\n").filter((l) => /ERROR|FATAL/i.test(l) && !new RegExp(benignos, "i").test(l));
}

it("voltar para a v1.180.0 e atualizar de novo: nada falha, e quem saiu no intervalo sai também daqui", async () => {
  const e = await abrirEmpresa();
  /** Uma tarefa que leu a pessoa, com entrega e um achado que cita a conversa dela em duas provas. */
  const lida = async () => {
    const p = await pessoa(e.org);
    const id = await criar(e);
    const t = await reivindicarSempre();
    await pool.query("insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) values ($1, $2, $3, true)", [e.org, t.execucao_id, p.conversa]);
    const relatorio = await valor(
      `insert into public.trabalhadores_relatorios (organization_id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
       values ($1, $2, '2030-01-01', '2030-01-02', 1, 1) returning id`, [e.org, t.execucao_id]);
    const achado = await valor<string>(
      `insert into public.trabalhadores_achados (organization_id, relatorio_id, ordem, categoria, titulo, explicacao, motivo_ignorado)
       values ($1, $2, 1, 'motivo_de_perda', 'Título fictício', 'Explicação fictícia', 'Motivo fictício') returning id`, [e.org, relatorio]);
    for (let n = 0; n < 2; n += 1) await pool.query("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id) values ($1, $2, $3)", [e.org, achado, p.conversa]);
    await entregar(t);
    await encerrar(t);
    const agente = await valor("insert into public.ai_agents (organization_id, name, system_prompt) values ($1, $2, 'x') returning id", [e.org, id]);
    const ensaio = await valor("insert into public.trabalhadores_ensaios (organization_id, tarefa_id, agent_id) values ($1, $2, $3) returning id", [e.org, id, agente]);
    await pool.query(
      `insert into public.trabalhadores_ensaio_casos (organization_id, ensaio_id, ordem, pergunta, contexto)
       values ($1, $2, 1, 'Pergunta fictícia', '{"historico": [], "liberado": {"motivo": "Liberação fictícia"}}')`, [e.org, ensaio]);
    return { ...p, id, achado };
  };
  const [antes, anonima, pessoal, excluida, fundida, fica] = [await lida(), await lida(), await lida(), await lida(), await lida(), await lida()];
  const daFamilia = await pessoa(e.org);
  const textos = (p: { id: string; achado: string }) =>
    valor<string>(
      `select concat_ws('/', t.pedido, n.titulo, a.titulo, a.motivo_ignorado, c.pergunta, c.contexto #>> '{liberado,motivo}') from public.trabalhadores_tarefas t
         join public.trabalhadores_entregas n on n.tarefa_id = t.id
         join public.trabalhadores_ensaios s on s.tarefa_id = t.id
         join public.trabalhadores_ensaio_casos c on c.ensaio_id = s.id, public.trabalhadores_achados a where t.id = $1 and a.id = $2`, [p.id, p.achado]);
  const redigidos = Array(5).fill("[redigido]").join("/");
  const intactos = "Faça algo fictício/Entrega fictícia/Título fictício/Motivo fictício/Pergunta fictícia/Liberação fictícia";
  const anonimizar = "update public.contacts set display_name = 'Cliente Anonimizado #1', is_anonymized = true, anonymized_at = now() where id = $1";
  await pool.query(anonimizar, [antes.contato]);
  expect([await textos(antes), await textos(anonima)]).toEqual([redigidos, intactos]);
  const forma = estrutura();

  expect(aplicarComoOUpdate(baselineDa("v1.180.0"))).toEqual([]);
  await pool.query(anonimizar, [anonima.contato]);
  await pool.query("update public.contacts set is_personal = true where id = any($1)", [[pessoal.contato, daFamilia.contato]]);
  await pool.query("update public.contacts set is_merged_into = $2 where id = $1", [fundida.contato, daFamilia.contato]);
  expect(await valor("select public.fn_apagar_contato_com_historico($1, $2)", [excluida.contato, e.org])).toBe(true);
  // Controle: aquela versão não conhece a tarefa nem a entrega.
  expect(await textos(anonima)).toContain("Faça algo fictício/Entrega fictícia");

  expect(aplicarComoOUpdate(readFileSync("supabase/baseline.sql", "utf8"))).toEqual([]);
  for (const p of [antes, anonima, pessoal, excluida, fundida]) expect(await textos(p)).toBe(redigidos);
  expect(await textos(fica)).toBe(intactos);
  expect(estrutura()).toEqual(forma);
  expect(await valor("select count(*)::int from pg_trigger where tgname = 'trg_trabalhadores_contato_pessoal'")).toBe(0);
  // Sem nada pendente, a limpeza só lê.
  expect(await valor("select public.fn_trabalhadores_refazer_limpeza()")).toBe(0);
}, 600_000);
