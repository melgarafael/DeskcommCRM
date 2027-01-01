import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Role } from "@/lib/auth/types";
import { proporMudanca, type QuemPropoe } from "@/lib/trabalhadores/propostas/criar";
import { decidirLinha, detalharLinha } from "@/lib/trabalhadores/propostas/fila";

import { criar, membro, pool, reivindicarSempre, valor, type Empresa } from "../invariants/trabalhadores-apoio";

/** Agente no ar, com número ligado e um modelo do catálogo. */
export async function agenteNoAr(org: string, autor: string, prompt = "Atenda com educação e tire dúvidas da loja.", nome = "Recepção") {
  const [agente, versao, canal] = [randomUUID(), randomUUID(), randomUUID()];
  const modelo = await valor<string>("select model_id from public.ai_models where provider = 'anthropic' and deprecated_at is null order by model_id limit 1");
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted) values ($1, $2, $3, 'WORKING', '\\x00')`,
    [canal, org, `agente-${canal}`],
  );
  await pool.query("insert into public.ai_agents (id, organization_id, name, system_prompt) values ($1, $2, $4, $3)", [agente, org, prompt, nome]);
  await versaoDoAgente({ org, agente, id: versao, numero: 1, prompt, modelo, canal, autor, status: "draft" });
  await pool.query("select * from public.fn_publish_ai_agent_version($1, $2, $3, true, null)", [org, agente, versao]);
  return { agente, versao, canal, modelo };
}

/** Como fica depois de `agente.criar` e de uma pessoa escolher o número: pausado e só com o rascunho. */
export async function agenteNuncaPublicado(org: string, autor: string, prompt = "Atenda com educação e tire dúvidas da loja.") {
  const [agente, rascunho, canal] = [randomUUID(), randomUUID(), randomUUID()];
  const modelo = await valor<string>("select model_id from public.ai_models where provider = 'anthropic' and deprecated_at is null order by model_id limit 1");
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted) values ($1, $2, $3, 'WORKING', '\\x00')`,
    [canal, org, `agente-${canal}`],
  );
  await pool.query("insert into public.ai_agents (id, organization_id, name, system_prompt, paused_at) values ($1, $2, 'Pós-venda', $3, now())", [agente, org, prompt]);
  await versaoDoAgente({ org, agente, id: rascunho, numero: 1, prompt, modelo, canal, autor, status: "draft" });
  return { agente, rascunho, canal, modelo };
}

export const versaoDoAgente = (v: {
  org: string; agente: string; id: string; numero: number; prompt: string; modelo: string; canal: string | null; autor: string; status: string;
}) =>
  pool.query(
    `insert into public.ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, created_by)
     values ($1, $2, $3, $4, $5, 'anthropic', $6, $7, $8, $9)`,
    [v.id, v.org, v.agente, v.numero, v.prompt, v.modelo, v.canal, v.status, v.autor],
  );

/** Uma tarefa em execução e a identidade de quem propõe, como a porta do trabalhador monta. */
export async function propondo(e: Empresa, dados: Record<string, unknown> = {}): Promise<QuemPropoe> {
  // Uma execução por vez na instalação: a do caso anterior sai da frente.
  await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where situacao in ('na_fila', 'rodando', 'parando')");
  await criar(e, dados);
  const t = await reivindicarSempre();
  return {
    orgId: e.org, tarefaId: t.tarefa_id, execucaoId: t.execucao_id, trabalhadorId: e.trabalhador, autor: e.autor,
    funcoes: ["treinador", "operador"], autonomia: 4, requestId: "req-teste",
  };
}

export const pedir = (admin: SupabaseClient, quem: QuemPropoe, operacao: string, conteudo: unknown) =>
  proporMudanca(admin, pool, quem, { operacao, conteudo, titulo: "Mudança fictícia", justificativa: "Motivo fictício" });

export const pessoaDe = async (org: string, role: Role) => ({ userId: await membro(org, role), role });

export async function decidir(
  admin: SupabaseClient, org: string, id: string, quem: { userId: string; role: Role },
  decisao: "aprovar" | "rejeitar" | "pedir_ajuste" = "aprovar", extra: { impressao?: string; excluidos?: string[]; comentario?: string } = {},
) {
  const impressao = extra.impressao ?? (await detalharLinha(admin, pool, org, id, quem)).impressao;
  return decidirLinha(admin, pool, { orgId: org, requestId: "req-teste", quem }, id, {
    decisao, impressao, excluidos: extra.excluidos ?? [], comentario: extra.comentario,
  });
}
