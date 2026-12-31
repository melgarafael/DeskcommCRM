import { randomUUID } from "node:crypto";

import pg from "pg";

/** Apoio dos invariantes da fila, das propostas e das rotinas do módulo `trabalhadores`. Só dados fictícios. */
export const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 12,
});

type Linha = Record<string, unknown>;
export const linhas = async <T = Linha>(texto: string, valores: unknown[] = []): Promise<T[]> =>
  (await pool.query(texto, valores)).rows as T[];
/** O valor da primeira coluna da primeira linha. */
export const valor = async <T = unknown>(texto: string, valores: unknown[] = []): Promise<T> =>
  Object.values((await linhas(texto, valores))[0] ?? {})[0] as T;
/** A mensagem do erro, ou "passou". */
export const erro = (promessa: Promise<unknown>): Promise<string> =>
  promessa.then(
    () => "passou",
    (e: Error) => e.message,
  );

/** Pela porta oficial, como numa instalação de verdade. */
export async function instalar(): Promise<string> {
  const admin = randomUUID();
  await pool.query("insert into auth.users (id, email) values ($1, $2)", [admin, `${admin}@trabalhadores.invariant.test`]);
  await pool.query(
    `insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'Teste do módulo Trabalhadores')`,
    [admin],
  );
  await pool.query("select public.fn_modulo_instalar($1, gen_random_uuid(), 'trabalhadores')", [admin]);
  return admin;
}

export interface Empresa {
  org: string;
  autor: string;
  trabalhador: string;
}

export async function membro(org: string, papel = "manager"): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@trabalhadores.invariant.test`]);
  await pool.query(
    "insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, $3, now())",
    [id, org, papel],
  );
  return id;
}

/** Colunas extras vão como estão para a linha do trabalhador. */
export async function contratar(org: string, colunas: Linha = {}): Promise<string> {
  const linha: Linha = {
    organization_id: org, nome: "Ana", funcoes: ["analista"], programa: "simulado", modalidade: "simulada", autonomia: 4,
    limite_por_dia: 24, ...colunas,
  };
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_equipe (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha),
  );
}

export async function abrirEmpresa(fuso = "America/Sao_Paulo", equipe: Linha = {}): Promise<Empresa> {
  const org = randomUUID();
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name, timezone, settings)
     values ($1, $2, 'Empresa fictícia', 'Empresa fictícia', $3, '{"trabalhadores": {"ativa": true}}')`,
    [org, `t-${org}`, fuso],
  );
  return { org, autor: await membro(org), trabalhador: await contratar(org, equipe) };
}

/** A conta de `titular`, ligada à entrada que o servidor informa agora. */
export async function ligarConta(e: Pick<Empresa, "org" | "autor">, programa = "claude_code"): Promise<string> {
  const sessao = randomUUID().replaceAll("-", "");
  await pool.query(
    `insert into public.trabalhadores_executores (programa, modalidade, saudavel, visto_em, conta, conta_sessao, conta_dono)
     values ($1, 'conta', true, now(), 'conectada', $2, $3)
     on conflict (programa, modalidade) do update set visto_em = now(), conta = 'conectada', conta_sessao = $2, conta_dono = $3`,
    [programa, sessao, e.autor],
  );
  return valor(
    `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao, conectada_em, sessao)
     values ($1, $2, $3, 'conta', 'conectada', now(), $4) returning id`,
    [e.org, e.autor, programa, sessao],
  );
}

export const criar = (e: Empresa, dados: Linha = {}): Promise<string> =>
  valor("select public.fn_trabalhadores_criar_tarefa($1, $2, $3)", [
    e.org, e.autor, JSON.stringify({ titulo: "Tarefa fictícia", pedido: "Faça algo fictício", trabalhador_id: e.trabalhador, ...dados }),
  ]);

export interface Trabalho {
  organization_id: string;
  execucao_id: string;
  tarefa_id: string;
  posse_id: string;
  tentativa: number;
  papel: "manager" | "admin";
  prazo_em: string;
  ponto: Linha | null;
  continua_de: string | null;
}
export const reivindicar = (programa = "simulado", modalidade = "simulada"): Promise<Trabalho | null> =>
  valor("select public.fn_trabalhadores_reivindicar($1, $2)", [programa, modalidade]);
export async function reivindicarSempre(): Promise<Trabalho> {
  const trabalho = await reivindicar();
  if (!trabalho) throw new Error("nenhuma execução foi reivindicada");
  return trabalho;
}
export const encerrar = (t: Trabalho, motivo: string | null = null, uso: Linha | null = null): Promise<string> =>
  valor("select public.fn_trabalhadores_encerrar($1, $2, $3, $4)", [t.execucao_id, t.posse_id, motivo, uso && JSON.stringify(uso)]);
export const sinal = (t: Trabalho, uso: Linha | null = null): Promise<string> =>
  valor("select public.fn_trabalhadores_sinal($1, $2, $3)", [t.execucao_id, t.posse_id, uso && JSON.stringify(uso)]);
export const entregar = (t: Trabalho) =>
  pool.query(
    `insert into public.trabalhadores_entregas (organization_id, tarefa_id, execucao_id, tipo, titulo, resumo, conteudo)
     values ($1, $2, $3, 'texto', 'Entrega fictícia', 'Resumo fictício', '{"texto": "fictício"}')`,
    [t.organization_id, t.tarefa_id, t.execucao_id],
  );
export const mudar = (e: Empresa, tarefa: string, acao: string): Promise<string> =>
  valor("select public.fn_trabalhadores_mudar($1, $2, $3, $4)", [e.org, tarefa, acao, e.autor]);
export const comentar = (e: Empresa, tarefa: string, tipo: string, texto = "Texto fictício"): Promise<string> =>
  valor("select public.fn_trabalhadores_comentar($1, $2, $3, $4, $5, null, null, null)", [e.org, tarefa, tipo, texto, e.autor]);
export const perguntar = (e: Empresa, t: Trabalho): Promise<string> =>
  valor("select public.fn_trabalhadores_comentar($1, $2, 'pergunta', 'Pergunta fictícia?', null, $3, $4, null)", [
    e.org, t.tarefa_id, e.trabalhador, t.execucao_id,
  ]);
export const varrer = (): Promise<number> => valor("select public.fn_trabalhadores_varrer()");
/** "situacao/motivo" da tarefa. */
export const tarefa = (id: string): Promise<string> =>
  valor("select concat_ws('/', situacao, motivo) from public.trabalhadores_tarefas where id = $1", [id]);
/** "situacao/motivo" de cada execução, da primeira à última. */
export const execucoes = async (id: string): Promise<string[]> =>
  (await linhas<{ s: string }>(
    "select concat_ws('/', situacao, motivo_falha) as s from public.trabalhadores_execucoes where tarefa_id = $1 order by tentativa",
    [id],
  )).map((l) => l.s);
export const eventos = async (id: string): Promise<string[]> =>
  (await linhas<{ tipo: string }>("select tipo from public.trabalhadores_eventos where tarefa_id = $1 order by seq", [id])).map((l) => l.tipo);

/** Contato com conversa e negócio, na mesma empresa. */
export async function pessoa(org: string): Promise<{ contato: string; conversa: string; negocio: string; canal: string }> {
  const [contato, conversa, negocio, canal, funil, etapa] = Array.from({ length: 6 }, () => randomUUID());
  await pool.query("insert into public.contacts (id, organization_id, display_name) values ($1, $2, 'Contato fictício')", [contato, org]);
  await pool.query(
    "insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')",
    [canal, org, `canal-${canal}`],
  );
  await pool.query(
    "insert into public.conversations (id, organization_id, contact_id, channel_session_id) values ($1, $2, $3, $4)",
    [conversa, org, contato, canal],
  );
  await pool.query("insert into public.crm_pipelines (id, organization_id, name, slug) values ($1, $2, 'Funil', $3)", [funil, org, `f-${funil}`]);
  await pool.query(
    "insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values ($1, $2, $3, 'Etapa', $4, 1)",
    [etapa, org, funil, `e-${etapa}`],
  );
  await pool.query(
    `insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title) values ($1, $2, $3, $4, $5, 'Negócio fictício')`,
    [negocio, org, funil, etapa, contato],
  );
  return { contato: contato!, conversa: conversa!, negocio: negocio!, canal: canal! };
}

/** Uma proposta com `itens` itens, pronta para decidir. */
export async function propor(t: Trabalho, itens = 1, colunas: Linha = {}, alvos: Linha[] = []): Promise<string> {
  const linha: Linha = {
    organization_id: t.organization_id, tarefa_id: t.tarefa_id, execucao_id: t.execucao_id, operacao: "negocios.tarefa",
    titulo: "Proposta fictícia", justificativa: "Justificativa fictícia", conteudo: '{"mensagem": "fictícia"}', impressao: "impressao-1",
    reversivel: true, ...colunas,
  };
  const nomes = Object.keys(linha);
  const id = await valor<string>(
    `insert into public.trabalhadores_propostas (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha),
  );
  for (let n = 0; n < itens; n += 1) {
    await pool.query(
      `insert into public.trabalhadores_itens (organization_id, proposta_id, ordem, alvo_tipo, alvo_id, acao, antes, depois)
       values ($1, $2, $3, $4, $5, 'criar', '{"a": 1}', '{"texto": "fictício"}')`,
      [t.organization_id, id, n + 1, alvos[n]?.tipo ?? "anotacao", alvos[n]?.id ?? null],
    );
  }
  return id;
}
