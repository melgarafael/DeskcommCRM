/**
 * A tarefa do CRM no Google Tasks — só de ida, e sem duplicar (#5951).
 *
 * ─── O que esta camada promete ─────────────────────────────────────────────
 *
 * Toda tarefa do CRM com responsável é espelhada na conta Google QUE ELE
 * conectou (`calendar_connections`, a mesma conexão por pessoa da Agenda). A
 * exportação é idempotente: a primeira escrita cria a tarefa no Google e grava
 * o par em `crm_task_google_tasks`; as seguintes atualizam o MESMO id remoto.
 *
 * Quem decide SE a tarefa pode ser exportada é o escopo concedido: sem
 * `https://www.googleapis.com/auth/tasks` na conexão, nada é chamado. O escopo
 * é OPCIONAL (não entra em `ESCOPOS_OBRIGATORIOS`) e só é pedido no
 * consentimento quando quem conecta pede a exportação — exigir o escopo novo
 * derrubaria toda conexão existente em `scope_missing`.
 *
 * ─── O que fica de fora desta fatia ────────────────────────────────────────
 *
 * - exclusão no Google quando a tarefa é apagada no CRM;
 * - volta do Google para o CRM (conclusão marcada lá);
 * - mover a tarefa entre listas (gravamos sempre em `@default`);
 * - limpeza da tarefa remota antiga quando o responsável muda de conexão.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { PROVEDOR_GOOGLE } from "@/lib/agenda/tipos";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Tarefa } from "@/lib/tarefas/tipos";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { temEscopoDeTarefas } from "./oauth";
import type { GoogleFetch } from "./transport";

const ENDPOINT_DAS_TAREFAS = "https://tasks.googleapis.com/tasks/v1";
export const LISTA_PADRAO_DO_GOOGLE = "@default";

const respostaDaTarefa = z.object({ id: z.string().min(1) }).passthrough();

async function corpoDaRecusa(r: Response): Promise<unknown> {
  try {
    const texto = (await r.text()).trim();
    return texto ? JSON.parse(texto) : null;
  } catch {
    return null;
  }
}

/** Recusa do Google Tasks — o status e o corpo ficam disponíveis para quem trata. */
export class GoogleTasksHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: number | null = null,
    readonly corpo: unknown = null,
  ) {
    super(`Google Tasks HTTP ${status}`);
  }
}

/**
 * O corpo que vai ao Google. Função pura para o teste provar o contrato sem rede.
 *
 * `completed` NÃO é enviado: o Google marca o carimbo da conclusão quando
 * recebe `status: "completed"`. `due` só vale quando a tarefa tem prazo; `null`
 * limpa o prazo no PATCH. O Google Tasks só conhece dois estados: fechada
 * (`done` ou `cancelled` no CRM) vira `completed`; o resto vira `needsAction`.
 */
export function corpoDaTarefaNoGoogle(
  tarefa: Pick<Tarefa, "title" | "description" | "due_date" | "status">,
): {
  title: string;
  notes: string | null;
  due: string | null;
  status: "completed" | "needsAction";
} {
  const fechada = tarefa.status === "done" || tarefa.status === "cancelled";
  return {
    title: tarefa.title,
    notes: tarefa.description ?? null,
    due: tarefa.due_date ?? null,
    status: fechada ? "completed" : "needsAction",
  };
}

function transporteDoGoogleTasks(accessToken: string, transport: GoogleFetch = fetch) {
  async function chamar(caminho: string, metodo: "POST" | "PATCH", corpo: unknown): Promise<unknown> {
    const r = await transport(`${ENDPOINT_DAS_TAREFAS}${caminho}`, {
      method: metodo,
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!r.ok) {
      throw new GoogleTasksHttpError(
        r.status,
        r.headers.has("retry-after") ? Number(r.headers.get("retry-after")) : null,
        await corpoDaRecusa(r),
      );
    }
    return r.status === 204 ? null : r.json();
  }
  const caminhoDaLista = (lista: string) => `/lists/${encodeURIComponent(lista)}/tasks`;
  return {
    async criar(lista: string, corpo: unknown): Promise<string> {
      return respostaDaTarefa.parse(await chamar(caminhoDaLista(lista), "POST", corpo)).id;
    },
    async atualizar(lista: string, id: string, corpo: unknown): Promise<void> {
      await chamar(`${caminhoDaLista(lista)}/${encodeURIComponent(id)}`, "PATCH", corpo);
    },
  };
}

export interface DependenciasDaExportacao {
  db?: SupabaseClient;
  fetch?: GoogleFetch;
  agora?: Date;
}

export type DesfechoDaExportacao =
  | "sem_responsavel"
  | "sem_conexao"
  | "criada"
  | "atualizada"
  | "falha_na_leitura";

export interface ResultadoDaExportacao {
  desfecho: DesfechoDaExportacao;
  google_task_id?: string;
}

interface ConexaoGoogle {
  id: string;
  oauth_access_token_encrypted: string | null;
  scopes: string[] | null;
}

interface VinculoDaTarefa {
  connection_id: string;
  task_list_id: string;
  google_task_id: string;
}

async function gravarVinculo(
  db: SupabaseClient,
  organizationId: string,
  tarefaId: string,
  conexaoId: string,
  googleTaskId: string,
  agora: Date,
): Promise<void> {
  const { error } = await db.from("crm_task_google_tasks").upsert(
    {
      organization_id: organizationId,
      task_id: tarefaId,
      connection_id: conexaoId,
      task_list_id: LISTA_PADRAO_DO_GOOGLE,
      google_task_id: googleTaskId,
      updated_at: agora.toISOString(),
    },
    { onConflict: "organization_id,task_id" },
  );
  if (error) throw new Error(`não consegui gravar o vínculo com o Google Tasks: ${error.message}`);
}

/**
 * Exporta a tarefa para o Google Tasks da pessoa responsável.
 *
 * ⚠️ Usa o admin client porque precisa decifrar o token de OUTRA pessoa (o
 * responsável da tarefa) e gravar em tabela service-only; por isso TODA query
 * filtra `organization_id` explicitamente — o valor vem do handler, nunca do
 * corpo. O contrato de erro é deixar a exceção subir para quem chamou decidir
 * (o handler registra e NÃO derruba a escrita já gravada no CRM).
 */
export async function exportarTarefaParaGoogleTasks(
  organizationId: string,
  tarefa: Tarefa,
  deps: DependenciasDaExportacao = {},
): Promise<ResultadoDaExportacao> {
  if (!tarefa.assigned_to) return { desfecho: "sem_responsavel" };

  const db = deps.db ?? createAdminClient();
  const agora = deps.agora ?? new Date();

  const { data: conexoes, error: erroDaConexao } = await db
    .from("calendar_connections")
    .select("id, oauth_access_token_encrypted, scopes")
    .eq("organization_id", organizationId)
    .eq("user_id", tarefa.assigned_to)
    .eq("provider", PROVEDOR_GOOGLE)
    .eq("status", "healthy");

  if (erroDaConexao) return { desfecho: "falha_na_leitura" };
  const conexao = ((conexoes ?? []) as ConexaoGoogle[]).find((c) => temEscopoDeTarefas(c.scopes));
  if (!conexao?.oauth_access_token_encrypted) return { desfecho: "sem_conexao" };

  const accessToken = await decryptWebhookSecret(db, conexao.oauth_access_token_encrypted);
  if (!accessToken) return { desfecho: "sem_conexao" };

  const { data: vinculo, error: erroDoVinculo } = await db
    .from("crm_task_google_tasks")
    .select("connection_id, task_list_id, google_task_id")
    .eq("organization_id", organizationId)
    .eq("task_id", tarefa.id)
    .maybeSingle();
  if (erroDoVinculo) return { desfecho: "falha_na_leitura" };

  const atual = vinculo as VinculoDaTarefa | null;
  const corpo = corpoDaTarefaNoGoogle(tarefa);
  const api = transporteDoGoogleTasks(accessToken, deps.fetch);

  if (atual && atual.connection_id === conexao.id) {
    try {
      await api.atualizar(atual.task_list_id, atual.google_task_id, corpo);
      return { desfecho: "atualizada", google_task_id: atual.google_task_id };
    } catch (erro) {
      // Tarefa apagada no Google: recria e atualiza o par, sem deixar dois ids.
      if (!(erro instanceof GoogleTasksHttpError) || (erro.status !== 404 && erro.status !== 410)) {
        throw erro;
      }
      const idNovo = await api.criar(LISTA_PADRAO_DO_GOOGLE, corpo);
      await gravarVinculo(db, organizationId, tarefa.id, conexao.id, idNovo, agora);
      return { desfecho: "criada", google_task_id: idNovo };
    }
  }

  const idNovo = await api.criar(LISTA_PADRAO_DO_GOOGLE, corpo);
  await gravarVinculo(db, organizationId, tarefa.id, conexao.id, idNovo, agora);
  return { desfecho: "criada", google_task_id: idNovo };
}
