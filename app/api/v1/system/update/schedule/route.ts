/**
 * PUT/DELETE /api/v1/system/update/schedule — agenda, troca o horário ou cancela a
 * atualização do servidor.
 *
 * Não cria run nenhum: guarda a INTENÇÃO (horário + versão travada). O run nasce no
 * heartbeat do agente, quando o horário chega — ver `despacharAgendamentoVencido`
 * em `lib/system/agendamento.ts` e a migration 9755.
 *
 * Quem pode: o dono do servidor (`is_platform_admin`) com ESCRITA e sem dívida de
 * MFA — as mesmas guardas do `POST /api/v1/system/update`, na mesma ordem.
 *
 * `PUT` aceita agendar só o que o "Atualizar agora" aceitaria (mesmas regras de
 * elegibilidade, extraídas para `lib/system/pedido-de-atualizacao.ts`) e só com
 * nenhuma atualização em curso. Agendar de novo troca o HORÁRIO e mantém a versão
 * travada: o admin que viu "1.5.0" no formulário não instala "1.6.0" por surpresa.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
} from "@/lib/auth/requirePlatformAdmin";
import { loadAuthUser } from "@/lib/auth/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  invalidarAvisoDaAtualizacao,
  recusaDoHorario,
  type AgendamentoCancelado,
  type AgendamentoCriado,
} from "@/lib/system/agendamento";
import {
  MENSAGEM_AGENDAMENTO_JA_COMECOU,
  MENSAGEM_AGENDAMENTO_MUDOU,
  MENSAGEM_AGENDAMENTO_SEM_DATA,
  MENSAGEM_ATUALIZACAO_EM_ANDAMENTO,
} from "@/lib/system/agendamento-mensagens";
import { avaliarElegibilidade, MENSAGEM_SEM_VERSAO_NOVA } from "@/lib/system/pedido-de-atualizacao";
import { newerOfficialRelease } from "@/lib/system/runtime-identity";
import { isRunStale } from "@/lib/system/update-run";

export const dynamic = "force-dynamic";

const corpoDoAgendamento = z
  .object({ scheduled_at: z.string().datetime({ offset: true }) })
  .strict();

/**
 * O usuário e as guardas de ESCRITA da instalação: devolve a resposta de recusa, ou
 * o id. `requireSupportWrite()` (guarda de efeito) é chamada em cada handler,
 * ANTES disto — o gate `suporte-cobertura-de-efeitos` a cobra por handler.
 */
async function guardas(): Promise<{ userId: string } | { recusa: Response }> {
  const user = await loadAuthUser();
  // `unauthenticated` (não `unauthorized`): esse último é reservado ao segredo
  // interno das rotas host↔app (lib/api/errors.ts) — aqui falta é sessão.
  if (!user) return { recusa: fail("unauthenticated", "Faça login para continuar.", 401) };
  try {
    await requirePlatformAdminEscrita();
  } catch (err) {
    return {
      recusa: falhaDaEscritaDePlatformAdmin(
        err,
        undefined,
        "Só o dono do servidor pode agendar a atualização do sistema.",
      ),
    };
  }
  return { userId: user.id };
}

/** Há run `dispatched` ainda dentro do prazo? (o vencido não bloqueia: o despacho o fecha) */
async function haRunEmCurso(db: ReturnType<typeof createAdminClient>, now: Date) {
  const { data, error } = await db
    .from("system_update_runs")
    .select("dispatched_at, scheduled_for")
    .eq("status", "dispatched")
    .order("dispatched_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { erro: error.message } as const;
  const run = data as { dispatched_at: string; scheduled_for: string | null } | null;
  return {
    emCurso: Boolean(run && !isRunStale(run.dispatched_at, now, run.scheduled_for)),
  } as const;
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const guarda = await guardas();
  if ("recusa" in guarda) return guarda.recusa;

  const corpo = corpoDoAgendamento.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", MENSAGEM_AGENDAMENTO_SEM_DATA, 422, {
      details: corpo.error.flatten(),
    });
  }
  const agora = new Date();
  const horario = new Date(corpo.data.scheduled_at);
  const recusaDoPrazo = recusaDoHorario(horario, agora);
  if (recusaDoPrazo) return fail("validation_failed", recusaDoPrazo, 422);

  const db = createAdminClient();
  const { data: version, error: versionError } = await db
    .from("system_version")
    .select(
      "current_version, latest_version, runtime_confirmation, agent_last_seen_at, compare_failed",
    )
    .eq("id", 1)
    .maybeSingle();
  if (versionError) {
    logger.error("[system/update/schedule] leitura de system_version falhou", {
      error: versionError.message,
    });
    return fail("internal_error", "Não consegui ler o estado da atualização.", 500);
  }

  const { data: existente, error: existenteError } = await db
    .from("system_update_schedules")
    .select("id, scheduled_at, to_version")
    .eq("status", "scheduled")
    .maybeSingle();
  if (existenteError) {
    logger.error("[system/update/schedule] leitura do agendamento falhou", {
      error: existenteError.message,
    });
    return fail("internal_error", "Não consegui ler o agendamento.", 500);
  }

  // Trocar o horário mantém a versão travada; agendar do zero trava a última release.
  const travada = (existente?.to_version as string | undefined) || (version?.latest_version ?? "");
  const elegibilidade = avaliarElegibilidade(version, { alvo: travada, exigeVersaoNova: true });
  if (!elegibilidade.elegivel) {
    return fail("state_conflict", elegibilidade.recusa.mensagem, 409);
  }
  // A MESMA regra do despacho (`despacharAgendamentoVencido`): a versão travada
  // precisa ser mais nova que a instalada em qualquer status de identidade — a
  // `legacy` não é comparada pela elegibilidade, e o PUT aceitaria o que o
  // heartbeat vai descartar.
  if (newerOfficialRelease(elegibilidade.current, travada) !== true) {
    return fail("state_conflict", MENSAGEM_SEM_VERSAO_NOVA, 409);
  }

  const run = await haRunEmCurso(db, agora);
  if ("erro" in run) {
    logger.error("[system/update/schedule] leitura do run em andamento falhou", {
      error: run.erro,
    });
    return fail("internal_error", "Não consegui ler o estado da atualização.", 500);
  }
  if (run.emCurso) return fail("state_conflict", MENSAGEM_ATUALIZACAO_EM_ANDAMENTO, 409);

  const horarioIso = horario.toISOString();
  const atualizar = async () =>
    db
      .from("system_update_schedules")
      // Remarcar transfere a autoria: o despacho confere o escopo de QUEM remarcou
      // por último (a auditoria registra o ator de cada troca).
      .update({
        scheduled_at: horarioIso,
        created_by: guarda.userId,
        deferred_reason: null,
        deferred_at: null,
      })
      .eq("status", "scheduled")
      .select("id, scheduled_at, to_version")
      .maybeSingle();

  let { data: gravado, error: gravacaoError } = await atualizar();
  let reagendado = Boolean(gravado);
  // Havia agendamento na leitura e o UPDATE não pegou linha: o heartbeat o despachou
  // (ou o admin o cancelou) no meio do caminho. NÃO se cria outro no lugar: o admin
  // editava aquele, e um novo agendamento nasceria à revelia, com a versão antiga.
  if (!gravacaoError && !gravado && existente) {
    return fail("state_conflict", MENSAGEM_AGENDAMENTO_MUDOU, 409);
  }
  // O INSERT só acontece quando não havia agendamento na leitura.
  if (!gravacaoError && !gravado) {
    const criado = await db
      .from("system_update_schedules")
      .insert({ scheduled_at: horarioIso, to_version: travada, created_by: guarda.userId })
      .select("id, scheduled_at, to_version")
      .single();
    gravado = criado.data;
    gravacaoError = criado.error;
    // Dois PUT simultâneos: o índice único parcial deixou passar só um INSERT. O
    // perdedor encontra a linha do vencedor e apenas troca o horário dela.
    if (gravacaoError?.code === "23505") {
      ({ data: gravado, error: gravacaoError } = await atualizar());
      reagendado = Boolean(gravado);
    }
  }
  if (gravacaoError) {
    logger.error("[system/update/schedule] gravação do agendamento falhou", {
      error: gravacaoError.message,
    });
    return fail("internal_error", "Não consegui gravar o agendamento.", 500);
  }
  // Dois PUT simultâneos sem agendamento prévio, e o do vencedor sumiu antes do
  // segundo UPDATE (despachado ou cancelado): o mesmo conflito.
  if (!gravado) {
    return fail("state_conflict", MENSAGEM_AGENDAMENTO_MUDOU, 409);
  }

  invalidarAvisoDaAtualizacao();
  await audit({
    action: "system.update_scheduled",
    actorUserId: guarda.userId,
    resourceType: "system_update_schedule",
    resourceId: gravado.id,
    metadata: {
      scheduled_at: gravado.scheduled_at,
      to_version: gravado.to_version,
      rescheduled: reagendado,
      ...(reagendado && existente ? { previous_scheduled_at: existente.scheduled_at } : {}),
    },
    actingAsPlatformAdmin: true,
  });

  const resposta: AgendamentoCriado = {
    id: gravado.id,
    scheduled_at: new Date(gravado.scheduled_at).toISOString(),
    to_version: gravado.to_version,
  };
  return ok(resposta);
}

export async function DELETE(_req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const guarda = await guardas();
  if ("recusa" in guarda) return guarda.recusa;

  const db = createAdminClient();
  const { data: cancelado, error } = await db
    .from("system_update_schedules")
    .update({
      status: "cancelled",
      cancelled_by: guarda.userId,
      resolved_at: new Date().toISOString(),
    })
    .eq("status", "scheduled")
    .select("id, scheduled_at, to_version")
    .maybeSingle();
  if (error) {
    logger.error("[system/update/schedule] cancelamento falhou", { error: error.message });
    return fail("internal_error", "Não consegui cancelar o agendamento.", 500);
  }

  if (cancelado) {
    invalidarAvisoDaAtualizacao();
    await audit({
      action: "system.update_schedule_cancelled",
      actorUserId: guarda.userId,
      resourceType: "system_update_schedule",
      resourceId: cancelado.id,
      metadata: { scheduled_at: cancelado.scheduled_at, to_version: cancelado.to_version },
      actingAsPlatformAdmin: true,
    });
    const resposta: AgendamentoCancelado = { cancelled: true };
    return ok(resposta);
  }

  // Nada `scheduled`: ou nunca houve (idempotente: 200), ou o heartbeat já o
  // despachou e a atualização está em curso — aí cancelar não desfaz o run, e
  // dizer "cancelado" seria mentira.
  const { data: despachado, error: despachadoError } = await db
    .from("system_update_schedules")
    .select("run_id")
    .eq("status", "dispatched")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (despachadoError) {
    logger.error("[system/update/schedule] leitura do agendamento despachado falhou", {
      error: despachadoError.message,
    });
    return fail("internal_error", "Não consegui ler o agendamento.", 500);
  }
  const runId = (despachado as { run_id: string | null } | null)?.run_id ?? null;
  if (runId) {
    const { data: run, error: runError } = await db
      .from("system_update_runs")
      .select("dispatched_at, scheduled_for")
      .eq("id", runId)
      .eq("status", "dispatched")
      .maybeSingle();
    if (runError) {
      logger.error("[system/update/schedule] leitura do run falhou", { error: runError.message });
      return fail("internal_error", "Não consegui ler o estado da atualização.", 500);
    }
    const ativo = run as { dispatched_at: string; scheduled_for: string | null } | null;
    if (ativo && !isRunStale(ativo.dispatched_at, new Date(), ativo.scheduled_for)) {
      return fail("state_conflict", MENSAGEM_AGENDAMENTO_JA_COMECOU, 409);
    }
  }
  const resposta: AgendamentoCancelado = { cancelled: false };
  return ok(resposta);
}
