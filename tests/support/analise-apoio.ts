import { randomUUID } from "node:crypto";

import { criar, linhas, type pessoa, pool, valor, type Empresa } from "@/tests/invariants/trabalhadores-apoio";
import type { CtxDaExecucao } from "@/lib/trabalhadores/analise/banco";

import { supabaseSobrePg } from "./analise-pg";

/** Cenários da análise e das medições. Só dados fictícios; todo instante é explícito, nunca `now()`. */
export const CONJUNTOS = ["fn_operacao_conversas_com_entrada"];
export const db = supabaseSobrePg(pool, CONJUNTOS);

type Linha = Record<string, unknown>;
export async function gravar(tabela: string, colunas: Linha): Promise<string> {
  const nomes = Object.keys(colunas);
  return valor(
    `insert into public.${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(colunas),
  );
}

/** Como se a mudança tivesse escapado aos gatilhos do banco: sobra só a conferência da aplicação. */
export async function semGatilhos(texto: string, valores: unknown[]): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("set session_replication_role = replica");
    await c.query(texto, valores);
  } finally {
    await c.query("set session_replication_role = origin");
    c.release();
  }
}

export type Pessoa = Awaited<ReturnType<typeof pessoa>>;
export const falar = (e: Empresa, p: Pick<Pessoa, "conversa" | "contato" | "canal">, em: string, colunas: Linha = {}): Promise<string> =>
  gravar("messages", {
    organization_id: e.org, conversation_id: p.conversa, channel_session_id: p.canal, contact_id: p.contato, type: "text", direction: "inbound",
    status: "received", body: "Mensagem fictícia", sent_at: em, created_at: em, ...colunas,
  });
export const responder = (e: Empresa, p: Pick<Pessoa, "conversa" | "contato" | "canal">, em: string, colunas: Linha = {}) =>
  falar(e, p, em, { direction: "outbound", status: "sent", sent_via: "ai", ...colunas });

/** Agente e versão publicada, sem o caminho de publicação: uma conexão só, com as conferências do banco desligadas. */
export async function publicarVersao(e: Empresa, em: string): Promise<{ agente: string; versao: string }> {
  const [agente, versao] = [randomUUID(), randomUUID()];
  const c = await pool.connect();
  try {
    await c.query("set session_replication_role = replica");
    await c.query("insert into public.ai_agents (id, organization_id, name, system_prompt) values ($1, $2, $3, 'Fictício')", [agente, e.org, agente]);
    await c.query(
      `insert into public.ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, published_at)
       values ($1, $2, $3, 1, 'Fictício', 'openai', 'ficticio', gen_random_uuid(), 'published', $4)`,
      [versao, e.org, agente, em],
    );
  } finally {
    await c.query("set session_replication_role = origin");
    c.release();
  }
  return { agente, versao };
}

/** `n` conversas com `mensagens` falas cada, uma conversa por minuto a partir de `em`. */
export async function encher(e: Empresa, n: number, em: string, mensagens = 1): Promise<void> {
  const canal = randomUUID();
  await pool.query(
    "insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')",
    [canal, e.org, `canal-${canal}`],
  );
  await pool.query(
    `with c as (
       insert into public.contacts (organization_id, display_name) select $1, 'Contato fictício ' || n from generate_series(1, $2) n returning id
     ), v as (
       insert into public.conversations (organization_id, contact_id, channel_session_id) select $1, id, $3 from c returning id, contact_id
     ), o as (select *, row_number() over (order by id) as n from v)
     select 1`,
    [e.org, n, canal],
  );
  await pool.query(
    `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_at, created_at)
     select $1, o.id, $2, o.contact_id, 'text', 'inbound', 'received', 'Mensagem fictícia', q, q
       from (select *, row_number() over (order by id) as n from public.conversations where channel_session_id = $2) o,
            generate_series(1, $4) m, lateral (select $3::timestamptz + o.n * interval '1 minute' + m * interval '1 second' as q) x`,
    [e.org, canal, em, mensagens],
  );
}

/** Execução nova da tarefa. A que estava aberta caiu. */
export async function executar(e: Empresa, tarefaId: string, agora: string): Promise<CtxDaExecucao> {
  await pool.query(
    `update public.trabalhadores_execucoes set situacao = 'falhou', motivo_falha = 'executor_caiu'
      where organization_id = $1 and tarefa_id = $2 and situacao = 'na_fila'`,
    [e.org, tarefaId],
  );
  const execucaoId = await valor<string>(
    `insert into public.trabalhadores_execucoes (organization_id, tarefa_id, tentativa, autor)
     select $1, $2, coalesce(max(tentativa), 0) + 1, $3 from public.trabalhadores_execucoes where organization_id = $1 and tarefa_id = $2
     returning id`,
    [e.org, tarefaId, e.autor],
  );
  return { admin: db, orgId: e.org, tarefaId, execucaoId, agora: () => new Date(agora) };
}

export async function analisar(e: Empresa, agora: string, dados: Linha): Promise<CtxDaExecucao> {
  return executar(e, await criar(e, { tipo: "investigar", ...dados }), agora);
}
export const naSelecao = (ctx: CtxDaExecucao) =>
  linhas<{ conversation_id: string; situacao: string; mensagens_lidas: number; motivo_fora: string | null }>(
    "select conversation_id, situacao, mensagens_lidas, motivo_fora from public.trabalhadores_selecao where tarefa_id = $1 order by ordem", [ctx.tarefaId],
  );
