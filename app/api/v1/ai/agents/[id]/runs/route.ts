/**
 * GET /api/v1/ai/agents/:id/runs (manager+) — as execuções DESTE agente.
 *
 * ## Por que esta rota mudou de tabela
 *
 * Ela lia `ai_agent_runs`, e a aba "Execuções" da tela do agente dizia
 * **"Nenhuma execução ainda"** enquanto o agente respondia no WhatsApp. Medido
 * na VPS de produção em 2026-08-30: `ai_agent_runs` com **0 linhas**, e
 * `llm_calls` com **130** de `purpose='agent_turn'` na mesma organização, a
 * última do próprio dia.
 *
 * `ai_agent_runs` só tem dois escritores no repo, e nenhum é o motor de
 * produção: a prévia `versions/[vid]/test` (o único vivo, só com
 * `is_dry_run=true`) e o runner legado (`runAgent`, em
 * `lib/ai/runtime/agent.ts`), sem chamador desde que perdeu a rota interna e o
 * dispatcher — o cron `app/api/v1/cron/agent-dispatcher` devolve
 * `{ skipped: true, deprecated: true }`. O motor que responde de verdade é o
 * `lib/agent-engine`, e ele registra em `llm_calls`.
 *
 * Uma tela que promete um registro que motor nenhum escreve é pior que uma tela
 * ausente: ela responde "não aconteceu nada" a quem está investigando
 * justamente por que nada aconteceu.
 *
 * ## O que muda para quem lê
 *
 * O SHAPE de saída é o mesmo (`AgentRunRow`) — a tabela, o drawer e o hook não
 * mudam. O que muda é a fonte, e com ela três campos que `llm_calls` não tem:
 * `agent_version_id`, `steps_count` e `tool_calls` saem `null`. Preferi `null`
 * a inventar: `null` a tela já sabe desenhar ("—"), e um zero fabricado em
 * "Steps" afirmaria que o turno não usou ferramenta nenhuma.
 *
 * ## O corte histórico, dito por escrito
 *
 * `llm_calls.agent_id` existia com FK e **nunca era escrita** (0 de 130 linhas
 * medidas). O conserto está em `lib/agent-engine/edge/llm/run-model-call.ts`,
 * e ele só vale dali para a frente: execuções anteriores ao deploy ficam com
 * `agent_id` nulo e **não aparecem aqui**. Não há como backfillar com
 * honestidade — o agente do turno não é derivável do que ficou gravado. Quem
 * precisa do histórico completo da organização usa `/app/ai/runs`, que lista
 * `llm_calls` sem filtrar por agente.
 *
 * Cursor pagination opaco base64 (created_at + id), como as demais rotas.
 * Filtro opcional ?status=.
 *
 * ## Sessão OU token de integração (Spec 33, R1)
 *
 * O token precisa de `config:read` e de papel admin (`tokenRole`), como o irmão
 * `GET /ai/agents/:id`. A organização sai de `authz.organizationId` (linha do
 * token, nunca do path). No ramo do token o cliente é a service role, que
 * ignora a RLS: o `organization_id` da consulta abaixo deixou de ser reforço e
 * é a única barreira.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { redigirTextoDoProvedor } from "@/lib/agent-engine/edge/llm/run-model-call";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { semLinhasPessoais } from "@/lib/inbox/contato-e-pessoal";
import { logger } from "@/lib/logger";

import type { SupabaseClient } from "@supabase/supabase-js";
import { runsListQuerySchema } from "@/lib/ai/agents/validation";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CALL_COLUMNS =
  "id, organization_id, agent_id, contact_id, purpose, status, error_code, error_message, " +
  "input_tokens, output_tokens, cost_cents, latency_ms, created_at, preview_run_id";

/**
 * O vocabulário de `llm_calls.status` ('ok' | 'erro') traduzido para o que a
 * tela desenha (`STATUS_VARIANT` em RunsTable: pending/running/completed/failed).
 * Sem esta tradução o badge cairia no `?? "outline"` e mostraria a palavra crua
 * do banco para o usuário.
 */
const STATUS_DO_BANCO_PARA_A_TELA: Record<string, string> = {
  ok: "completed",
  erro: "failed",
};
/** A tradução inversa, para o filtro `?status=` continuar valendo. */
const STATUS_DA_TELA_PARA_O_BANCO: Record<string, string> = {
  completed: "ok",
  failed: "erro",
};

interface LlmCallRow {
  id: string;
  organization_id: string;
  agent_id: string | null;
  contact_id: string | null;
  purpose: string | null;
  status: string | null;
  error_code: string | null;
  error_message: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_cents: number | null;
  latency_ms: number | null;
  created_at: string;
  /**
   * O run de prévia que causou esta chamada (#4426) — `null` em toda execução
   * real. É por ele que a linha do teste encontra a pergunta e a resposta.
   */
  preview_run_id: string | null;
}

/**
 * A chamada principal do teste (botão Testar): é a única que mostra a pergunta,
 * a resposta e as ações do run. As outras chamadas do mesmo teste (#4664) são
 * dry-run, mas não são donas desse texto.
 */
function levaOTextoDoTeste(c: LlmCallRow): boolean {
  return c.purpose === "agent_preview" && c.contact_id === null;
}

/** O que o run de PRÉVIA guarda (#4426) e a linha de teste passa a mostrar. */
export interface ConteudoDoTeste {
  input_text: string | null;
  output_text: string | null;
  /**
   * As AÇÕES que o teste propôs (`ai_agent_runs.tool_calls`, escrito pelo POST
   * `/test`). Sem elas o trace da linha de teste cai em "Sem trace disponível.":
   * as propostas existiam no banco e nenhuma tela as lia.
   */
  tool_calls: unknown;
}

type ClienteDeSessao = SupabaseClient;

/**
 * Busca, para as linhas de TESTE desta página, o que o run de prévia guardou:
 * a pergunta, a resposta e as ações propostas.
 *
 * ─── Por que uma segunda consulta, e por que por `id` ──────────────────────
 *
 * A aba lê `llm_calls` — é o motor que responde de verdade —, e o texto mora em
 * `ai_agent_runs` (o único escritor vivo dela é a prévia). O elo é
 * `llm_calls.preview_run_id`, então a busca é `in (ids)` sobre a PK: UMA
 * consulta por página, indexada, e não um `select` por linha.
 *
 * O filtro por organização é obrigatório aqui, embora `id` já seja único: pela
 * sessão a policy de `ai_agent_runs` repete o recorte, mas pelo token (Spec 33)
 * o cliente é a service role, que ignora a RLS, e esta consulta passa a ser a
 * única barreira entre a página e o run de outra organização.
 *
 * Falhar aqui NÃO derruba a lista: a aba continua com custo, tokens e status, e
 * a linha do teste volta sem texto — o estado de antes do conserto. O aviso vai
 * para o log, porque um texto que some em silêncio é o defeito que esta issue
 * descreve.
 */
async function textosDoTeste(
  supabase: ClienteDeSessao,
  organizationId: string,
  chamadas: readonly LlmCallRow[],
  requestId: string,
): Promise<Map<string, ConteudoDoTeste>> {
  const mapa = new Map<string, ConteudoDoTeste>();
  const ids = Array.from(
    new Set(
      chamadas
        .filter(levaOTextoDoTeste)
        .map((c) => c.preview_run_id)
        .filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  );
  if (ids.length === 0) return mapa;

  const { data, error } = await supabase
    .from("ai_agent_runs")
    .select("id, input_text, output_text, tool_calls")
    .eq("organization_id", organizationId)
    .in("id", ids);

  if (error) {
    logger.warn("[ai.runs] texto do teste não lido (a lista segue sem ele)", {
      request_id: requestId,
      runs: ids.length,
      error: error.message,
    });
    return mapa;
  }

  for (const linha of (data ?? []) as Array<{ id: string } & ConteudoDoTeste>) {
    mapa.set(linha.id, {
      input_text: linha.input_text,
      output_text: linha.output_text,
      tool_calls: linha.tool_calls,
    });
  }
  return mapa;
}

/**
 * `llm_calls` → o shape que a tela já consome. Exportada para o teste medir o
 * mapeamento sem precisar de banco (`tests/unit/aba-de-execucoes-le-o-motor-vivo`).
 */
export function paraLinhaDeExecucao(
  c: LlmCallRow,
  textoDoRun: ConteudoDoTeste | null = null,
): Record<string, unknown> {
  // O texto e as ações são do run inteiro, e o checkpoint e os classificadores
  // do mesmo teste carregam o mesmo `preview_run_id` (#4664). Só a chamada
  // principal os exibe; repetir nas outras atribuiria a elas ações que não
  // propuseram.
  const texto = levaOTextoDoTeste(c) ? textoDoRun : null;
  return {
    id: c.id,
    organization_id: c.organization_id,
    agent_id: c.agent_id,
    // `llm_calls` não guarda a VERSÃO do agente. Null e não "" — a tela
    // distingue ausência de vazio, e "" seria afirmar uma versão sem nome.
    agent_version_id: null,
    conversation_id: null,
    contact_id: c.contact_id,
    channel_session_id: null,
    inbound_message_id: null,
    outbound_message_id: null,
    status: STATUS_DO_BANCO_PARA_A_TELA[c.status ?? ""] ?? (c.status ?? "completed"),
    abort_reason: null,
    error_code: c.error_code,
    error_message: c.error_message && redigirTextoDoProvedor(c.error_message),
    tokens_in: c.input_tokens,
    tokens_out: c.output_tokens,
    cost_cents: c.cost_cents,
    latency_ms: c.latency_ms,
    // Nenhum dos três existe em `llm_calls`. Ver o cabeçalho: null é honesto,
    // zero seria uma afirmação falsa sobre o turno.
    steps_count: null,
    // #4426: a linha de TESTE recebe as ações que a prévia propôs — elas já
    // estão gravadas em `ai_agent_runs.tool_calls` (é o que o drawer desenha no
    // trace). Nada é copiado para `llm_calls`: a leitura é do mesmo run.
    tool_calls: texto?.tool_calls ?? null,
    // `agent_preview` NÃO quer dizer teste: o rascunho do modo assistido
    // (`reply-drafts.ts`, `kind: "assisted"`) grava o mesmo purpose sobre conversa
    // real com contato real. O que separa o ensaio é o contato: o sandbox roda com
    // `contactId: null` (`TurnPreview.contactId` — "null means a scenario"), e é
    // isso que chega a `llm_calls.contact_id`. Desde a #4664, o checkpoint e os
    // classificadores do teste também gravam o agente e o `preview_run_id` — sem
    // o segundo termo, apareceriam na aba como atendimento real. O assistido tem
    // contato e continua real; o turno real tem `preview_run_id` nulo.
    is_dry_run:
      c.contact_id === null && (c.purpose === "agent_preview" || c.preview_run_id !== null),
    // #4426: o conteúdo do teste, quando a linha é de teste. `null` em toda
    // execução real — e não `""`, que a tela desenharia como caixa vazia.
    input_text: texto?.input_text ?? null,
    output_text: texto?.output_text ?? null,
    started_at: c.created_at,
    completed_at: c.created_at,
    created_at: c.created_at,
  };
}

type Ctx = { params: Promise<{ id: string }> };

interface CursorPayload {
  started_at: string;
  id: string;
}

function encodeCursor(p: CursorPayload): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}

function decodeCursor(raw: string): CursorPayload | null {
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const p = JSON.parse(json) as CursorPayload;
    if (typeof p.id !== "string" || typeof p.started_at !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  if (!UUID_RX.test(id)) return fail("invalid_request", "id inválido.", 400, { requestId });

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ai_agents",
    role: "manager",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "ai_agents", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const { organizationId, supabase } = authz;

  const sp = req.nextUrl.searchParams;
  const parsed = runsListQuerySchema.safeParse({
    cursor: sp.get("cursor") ?? undefined,
    limit: sp.get("limit") ?? undefined,
    status: sp.get("status") ?? undefined,
  });
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const q = parsed.data;

  let query = supabase
    .from("llm_calls")
    .select(CALL_COLUMNS)
    // `organization_id` explícito: pela sessão a RLS repete o filtro; pelo
    // token o cliente é a service role e este é o único.
    .eq("organization_id", organizationId)
    .eq("agent_id", id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(q.limit + 1);

  if (q.status) {
    query = query.eq("status", STATUS_DA_TELA_PARA_O_BANCO[q.status] ?? q.status);
  }

  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    if (!c) return fail("invalid_request", t("cursor inválido."), 400, { requestId });
    // Tuple-aware seek: created_at < c.started_at OR (=, id < c.id).
    query = query.or(
      `created_at.lt.${c.started_at},and(created_at.eq.${c.started_at},id.lt.${c.id})`,
    );
  }

  const { data, error } = await query;
  if (error) return fail("internal_error", t("Erro ao listar execuções."), 500, { requestId });

  const chamadas = (data ?? []) as unknown as LlmCallRow[];
  // #4426: as linhas de TESTE levam a pergunta e a resposta; as reais ficam sem
  // texto (o mapa só tem as prévias desta página).
  const textos = await textosDoTeste(supabase, organizationId, chamadas, requestId);
  const rows = chamadas.map((c) =>
    paraLinhaDeExecucao(c, (c.preview_run_id && textos.get(c.preview_run_id)) || null),
  );
  const hasMore = rows.length > q.limit;
  const slice = hasMore ? rows.slice(0, q.limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ started_at: last.started_at as string, id: last.id as string })
      : null;

  // O cursor é o da página lida; por token, a execução de contato pessoal não sai.
  const visiveis =
    authz.via === "token" ? await semLinhasPessoais(organizationId, slice, { contact_id: "contacts" }) : slice;
  return ok(visiveis, {
    requestId,
    meta: { cursor: nextCursor, has_more: hasMore },
  });
}
