import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  TETO_DE_CLIENTES_POR_RODADA,
  previaDaAnaliseDoHistoricoSchema,
  type PreviaDaAnaliseDoHistorico,
} from "@/lib/channels/historico/analise";
import { calcularPrevia, lerSessaoDoHistorico, type SessaoDoHistorico } from "@/lib/channels/historico/previa";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { extractBearer } from "@/lib/mcp/auth";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * A importação do histórico do número (#999), pela tela de conexões.
 *
 * A rota NUNCA executa rodada: ela só cria e muda o ESTADO da linha em
 * `importacoes_de_historico`. Quem anda o acervo é o cron
 * (`app/api/v1/cron/historico-import`), uma rodada por importação `rodando` a
 * cada chamada. Assim o clique responde na hora e a importação não depende de
 * a aba ficar aberta.
 *
 * Transições:
 *   - `previa`   → cria linha `previa` com os números (teto de custo na lib);
 *                  409 se o número já tem uma `rodando`;
 *   - `importar` → `previa` → `rodando`;
 *   - `cancelar` → `previa`/`aguardando`/`rodando`/`erro` → `cancelada`
 *                  (`aguardando` é a recuperação da queda, Spec 32);
 *   - `retomar`  → `erro` → `rodando`, limpando o erro.
 * Fora disso, 409. Uma `rodando` por número: o índice único parcial da 0761
 * garante, e a rota traduz o 23505 em 409.
 *
 * A tabela só aceita escrita do service role (RLS), daí o cliente admin, e
 * toda cadeia carrega a organização ativa e o número do path.
 */
const TABELA = "importacoes_de_historico";
/** O que o GET devolve. `cursor` fica fora: é o estado interno da rodada e aponta a conversa em curso. */
const COLUNAS_DO_ANDAMENTO =
  "id, organization_id, channel_session_id, status, origem, escopo, dias, desde, ate, previa, conversas_feitas, " +
  "mensagens_gravadas, mensagens_existentes, mensagens_ignoradas, midias_baixadas, midias_indisponiveis, erro, " +
  "numero_esperado, evento_de_saida_id, criada_por, created_at, updated_at";
const ACERVO_DESLIGADO = "Ligue 'Guardar o histórico' e conecte o número de novo";

/** A sessão da org, ou a resposta de erro (404 sem sessão, 500 se o banco falhou). */
async function sessaoOuFalha(
  db: SupabaseClient,
  orgId: string,
  id: string,
  requestId: string,
): Promise<{ sessao: SessaoDoHistorico } | { resposta: Response }> {
  try {
    const sessao = await lerSessaoDoHistorico(db, orgId, id);
    if (!sessao) return { resposta: fail("not_found", "Canal não encontrado.", 404, { requestId }) };
    return { sessao };
  } catch (err) {
    logger.error("[historico] leitura da sessão falhou", { requestId, detail: err instanceof Error ? err.message : "erro" });
    return { resposta: fail("internal_error", "Não foi possível ler o canal.", 500, { requestId }) };
  }
}

/**
 * Escopo da importação (Spec 32): `so_crm` traz só os chats de quem já tem ficha
 * viva no CRM, sem criar ficha nova. É o padrão desde a Spec 32: quem pede a
 * importação do histórico pela tela ganha o escopo mais seguro, e `todos` é uma
 * escolha explícita do administrador.
 */
const ESCOPO = z.enum(["todos", "so_crm"]);

const corpo = z.discriminatedUnion("acao", [
  z.object({
    acao: z.literal("previa"),
    dias: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]),
    escopo: ESCOPO.default("so_crm"),
  }),
  z.object({ acao: z.literal("importar"), importacaoId: z.uuid() }),
  z.object({ acao: z.literal("cancelar"), importacaoId: z.uuid() }),
  z.object({ acao: z.literal("retomar"), importacaoId: z.uuid() }),
  // `clientesConfirmados` é a contagem que a tela MOSTROU e o administrador
  // confirmou (decisão 315, alternativa A). Sem ela não há análise, e nunca se
  // enfileira mais do que ela — nem mais que o teto da rodada.
  z.object({
    acao: z.literal("analisar"),
    importacaoId: z.uuid(),
    clientesConfirmados: z.number().int().min(1).max(TETO_DE_CLIENTES_POR_RODADA),
  }),
]);

/**
 * Estados em que uma importação ainda está "em andamento" no número. A da queda
 * nasce `aguardando` e o cron a leva a `rodando`: a manual não pode passar na
 * frente de nenhuma das duas (o índice único só cobre `rodando`).
 */
const EM_ANDAMENTO = ["aguardando", "rodando"] as const;

/** De onde cada ação pode partir, para onde vai e o que audita. */
const TRANSICOES = {
  importar: { de: ["previa"], para: "rodando", acao: "channel.historico_import_started" },
  cancelar: { de: ["previa", "rodando", "erro", "aguardando"], para: "cancelada", acao: "channel.historico_import_cancelled" },
  retomar: { de: ["erro"], para: "rodando", acao: "channel.historico_import_resumed" },
} as const satisfies Record<string, { de: readonly string[]; para: string; acao: AuditAction }>;

/**
 * Há importação em andamento neste número (manual ou da queda)? Erro de leitura
 * vira erro, não "livre": a checagem falha fechada.
 */
async function haImportacaoEmAndamento(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  canalId: string,
): Promise<{ ocupado: boolean } | { erro: true }> {
  const { data, error } = await admin
    .from(TABELA)
    .select("id")
    .eq("organization_id", orgId)
    .eq("channel_session_id", canalId)
    .in("status", [...EM_ANDAMENTO])
    .limit(1)
    .maybeSingle();
  if (error) return { erro: true };
  return { ocupado: data !== null };
}

/**
 * A prévia da rodada de análise (`fn_previa_historico_analise`, migration 9350):
 * contagem limitada ao teto, o que fica para a próxima, os pulados e a
 * estimativa de custo contra o orçamento mensal que já existe.
 */
async function lerPreviaDaAnalise(
  db: SupabaseClient,
  orgId: string,
  importacaoId: string,
): Promise<{ previa: PreviaDaAnaliseDoHistorico } | { erro: true }> {
  const { data, error } = await db.rpc("fn_previa_historico_analise", {
    p_org: orgId,
    p_importacao: importacaoId,
    p_limite: TETO_DE_CLIENTES_POR_RODADA,
  });
  const lida = previaDaAnaliseDoHistoricoSchema.safeParse(data);
  if (error || !lida.success) return { erro: true };
  return { previa: lida.data };
}

export async function GET(req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();

  // DOIS PORTÕES, UM CORPO (Spec 33, R3). O token `dsk_…` (escopo `mcp:read`,
  // papel admin) entra por `resolveAuthDual`; a sessão segue pelo `requireRole`
  // de sempre. A organização vem da linha do token ou da sessão, nunca do path.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_sessions",
      role: "admin",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "channel_sessions", requestId);
    if (teto) return teto;
    return lerHistorico(authz.supabase, authz.organizationId, (await params).id, requestId, true);
  }

  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  return lerHistorico(createAdminClient(), auth.org.orgId, (await params).id, requestId);
}

async function lerHistorico(
  db: SupabaseClient,
  organizationId: string,
  id: string,
  requestId: string,
  porToken = false,
): Promise<Response> {
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });
  const lida = await sessaoOuFalha(db, organizationId, id, requestId);
  if ("resposta" in lida) return lida.resposta;
  const { sessao } = lida;
  const { data, error } = await db
    .from(TABELA)
    .select(COLUNAS_DO_ANDAMENTO)
    .eq("organization_id", organizationId)
    .eq("channel_session_id", id)
    .eq("origem", "manual")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
  const { data: daQueda, error: erroDaQueda } = await db
    .from(TABELA)
    .select(COLUNAS_DO_ANDAMENTO)
    .eq("organization_id", organizationId)
    .eq("channel_session_id", id)
    .eq("origem", "queda")
    .in("status", [...EM_ANDAMENTO])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroDaQueda) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
  let analise: Record<string, number> | null = null;
  let previaAnalise: PreviaDaAnaliseDoHistorico | null = null;
  if (data && (data as { status?: string }).status === "concluida") {
    const importacaoId = (data as unknown as { id: string }).id;
    const { data: resumo, error: erroDoResumo } = await db.rpc("fn_resumo_historico_analise", {
      p_org: organizationId,
      p_importacao: importacaoId,
    });
    if (erroDoResumo) return fail("internal_error", "Não foi possível ler a análise.", 500, { requestId });
    analise = (resumo ?? null) as Record<string, number> | null;
    // A contagem e a estimativa que a tela mostra ANTES da confirmação. Durante
    // uma rodada a tela repete o GET a cada 10 s e não oferece rodada nova:
    // a prévia (que lê todas as mensagens da importação) espera ela acabar.
    const analisando = (analise?.pending ?? 0) + (analise?.running ?? 0) > 0;
    if (!analisando) {
      const lida = await lerPreviaDaAnalise(db, organizationId, importacaoId);
      if ("erro" in lida) return fail("internal_error", "Não foi possível ler a análise.", 500, { requestId });
      previaAnalise = lida.previa;
    }
  }
  // O texto do erro pode citar o endereço do chat: o token recebe só o código, que vem antes dos dois-pontos.
  const andamento = (linha: unknown) => {
    const lida = linha as { erro?: string | null } | null;
    return porToken && lida?.erro ? { ...lida, erro: /^[a-z][a-z0-9_]*(?=:|$)/.exec(lida.erro)?.[0] ?? "erro" } : lida;
  };
  return ok(
    {
      guardar_historico: sessao.guardarHistorico,
      importacao: andamento(data),
      recuperacao_da_queda: andamento(daQueda),
      analise,
      previa_analise: previaAnalise,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });
  const parsed = corpo.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Pedido de importação inválido.", 422, { requestId });

  const orgId = auth.org.orgId;
  const admin = createAdminClient();
  const lida = await sessaoOuFalha(admin, orgId, id, requestId);
  if ("resposta" in lida) return lida.resposta;
  const { sessao } = lida;
  const auditar = (action: AuditAction, metadata: Record<string, unknown>) =>
    void audit({
      action,
      actorUserId: auth.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: id,
      requestId,
      metadata,
    });

  const pedido = parsed.data;
  if (pedido.acao === "previa") {
    if (!sessao.guardarHistorico || !sessao.nomeNoCanal) return fail("state_conflict", ACERVO_DESLIGADO, 409, { requestId });
    // Com uma `rodando` (ou a da queda, `aguardando`) no número, a prévia nova
    // viraria a mais recente no GET e esconderia a que está andando. Duas abas.
    const andamento = await haImportacaoEmAndamento(admin, orgId, id);
    if ("erro" in andamento) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
    if (andamento.ocupado) return fail("state_conflict", "Já há uma importação em andamento neste número.", 409, { requestId });
    let previa;
    try {
      previa = await calcularPrevia(admin, orgId, pedido.escopo, sessao.nomeNoCanal, pedido.dias);
    } catch (err) {
      logger.warn("[historico] prévia falhou", { requestId, detail: err instanceof Error ? err.message : "erro" });
      return fail("channel_unavailable", "O servidor do canal não respondeu. Tente de novo em instantes.", 502, { requestId });
    }
    const { data, error } = await admin
      .from(TABELA)
      .insert({
        organization_id: orgId,
        channel_session_id: id,
        status: "previa",
        dias: pedido.dias,
        escopo: pedido.escopo,
        previa,
        criada_por: auth.user.id,
      } as never)
      .select("*")
      .single();
    if (error || !data) return fail("internal_error", "Não foi possível gravar a prévia.", 500, { requestId });
    const importacao = data as { id: string };
    auditar("channel.historico_previa", { importacao_id: importacao.id, dias: pedido.dias, previa });
    return ok({ importacao }, { requestId });
  }

  if (pedido.acao === "analisar") {
    const { data: importacao, error: erroDaImportacao } = await admin
      .from(TABELA)
      .select("id, status, origem")
      .eq("id", pedido.importacaoId)
      .eq("organization_id", orgId)
      .eq("channel_session_id", id)
      .maybeSingle();
    if (erroDaImportacao) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
    if (!importacao) return fail("not_found", "Importação não encontrada.", 404, { requestId });
    if (importacao.status !== "concluida" || importacao.origem !== "manual") {
      return fail("invalid_state_transition", "Somente uma importação manual concluída pode ser analisada.", 409, { requestId });
    }
    const lida = await lerPreviaDaAnalise(admin, orgId, pedido.importacaoId);
    if ("erro" in lida) return fail("internal_error", "Não foi possível ler a análise.", 500, { requestId });
    const { previa } = lida;
    // Uma rodada por vez: duas abas (ou dois cliques) somariam duas rodadas e
    // furariam o teto que o administrador confirmou.
    if (previa.em_andamento > 0) {
      return fail("state_conflict", "Uma rodada de análise ainda está em andamento.", 409, { requestId });
    }
    if (previa.nesta_rodada === 0) {
      return fail("state_conflict", "Não há clientes para analisar nesta importação.", 409, { requestId });
    }
    const { data: resumo, error: erroDoResumo } = await admin.rpc("fn_resumo_historico_analise", {
      p_org: orgId,
      p_importacao: pedido.importacaoId,
    });
    if (erroDoResumo) return fail("internal_error", "Não foi possível ler a análise.", 500, { requestId });
    // O limite é o que o administrador confirmou. Se a contagem cresceu desde a
    // tela, o excedente fica para a próxima rodada; se diminuiu, vai o que há.
    const { data: enfileiradas, error } = await admin.rpc("fn_enqueue_historico_analise", {
      p_org: orgId,
      p_importacao: pedido.importacaoId,
      p_limite: pedido.clientesConfirmados,
    });
    if (error) return fail("internal_error", "Não foi possível iniciar a análise.", 500, { requestId });
    const clientesNaRodada = Number(enfileiradas ?? 0);
    auditar("channel.historico_analysis_started", {
      importacao_id: pedido.importacaoId,
      clientes_confirmados: pedido.clientesConfirmados,
      clientes_na_rodada: clientesNaRodada,
      clientes_para_a_proxima_rodada: Math.max(previa.nesta_rodada + previa.restantes - clientesNaRodada, 0),
      pulados_por_recusa_de_ia: previa.pulados_recusa,
      pulados_por_estado_mais_novo: previa.pulados_mais_novos,
      teto_da_rodada: TETO_DE_CLIENTES_POR_RODADA,
      estimativa_cents: previa.estimativa_cents,
      // O gasto REAL das rodadas anteriores desta importação (llm_calls pelos
      // jobs dela): cada rodada nova registra quanto as anteriores custaram.
      gasto_ate_aqui_cents: Number((resumo as { gasto_cents?: number } | null)?.gasto_cents ?? 0),
      gasto_do_mes_cents: previa.gasto_do_mes_cents,
      teto_mensal_cents: previa.teto_mensal_cents,
    });
    return ok({ importacao, clientes_na_rodada: clientesNaRodada }, { requestId });
  }

  const t = TRANSICOES[pedido.acao];
  if (pedido.acao === "importar" && !sessao.guardarHistorico) {
    return fail("state_conflict", ACERVO_DESLIGADO, 409, { requestId });
  }
  // Com a recuperação da queda aberta, a manual espera: a da queda já tem a vez.
  if (pedido.acao === "importar") {
    const andamento = await haImportacaoEmAndamento(admin, orgId, id);
    if ("erro" in andamento) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
    if (andamento.ocupado) return fail("state_conflict", "Já há uma importação em andamento neste número.", 409, { requestId });
  }
  const daImportacao = () =>
    admin.from(TABELA).select("id, status").eq("id", pedido.importacaoId).eq("organization_id", orgId).eq("channel_session_id", id);

  const { data: atual, error: erroDeLeitura } = await daImportacao().maybeSingle();
  if (erroDeLeitura) return fail("internal_error", "Não foi possível ler a importação.", 500, { requestId });
  if (!atual) return fail("not_found", "Importação não encontrada.", 404, { requestId });

  const patch: Record<string, unknown> = { status: t.para, updated_at: new Date().toISOString() };
  if (pedido.acao === "retomar") patch.erro = null;
  const { data: mudadas, error } = await admin
    .from(TABELA)
    .update(patch as never)
    .eq("id", pedido.importacaoId)
    .eq("organization_id", orgId)
    .eq("channel_session_id", id)
    .in("status", [...t.de])
    .select("*");
  if (error) {
    if ((error as { code?: string }).code === "23505") {
      return fail("state_conflict", "Já há uma importação em andamento neste número.", 409, { requestId });
    }
    return fail("internal_error", "Não foi possível mudar a importação.", 500, { requestId });
  }
  const importacao = (mudadas ?? [])[0] as { id: string; status: string } | undefined;
  if (!importacao) {
    return fail("invalid_state_transition", "Esta importação não pode mais fazer isso.", 409, { requestId });
  }
  auditar(t.acao, { importacao_id: importacao.id, de: (atual as { status: string }).status, para: t.para });
  return ok({ importacao }, { requestId });
}
