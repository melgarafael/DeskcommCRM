/**
 * Agendamento da atualização do servidor — o que o dono da instalação marca para
 * uma data e hora, e o que todo usuário logado vê enquanto ele espera.
 *
 * ## O desenho (a decisão inteira está na migration 9755)
 *
 * O run `dispatched` NÃO nasce no clique de agendar: nasce no HEARTBEAT do agente
 * do host, quando `scheduled_at <= now()`, dentro da função SQL atômica
 * `fn_system_update_dispatch_schedule`. O `agent.sh` não muda — para ele, o run
 * criado ali é indistinguível do que a rota manual cria.
 *
 * ## Este arquivo
 *
 *  - os TIPOS do contrato backend → frontend (as rotas e os hooks os importam);
 *  - os limites de antecedência;
 *  - `calcularAviso`: função pura que transforma o agendamento (e o run, se já
 *    nasceu) no aviso que a tela mostra — testável sem banco nem relógio global;
 *  - o memo de 30 s do aviso público, com invalidação por geração;
 *  - o despacho que o heartbeat chama.
 *
 * O aviso é PÚBLICO para qualquer usuário autenticado de qualquer organização:
 * por isso nunca carrega versão, autor nem o motivo de um adiamento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  MENSAGEM_ANTECEDENCIA_MAXIMA,
  MENSAGEM_ANTECEDENCIA_MINIMA,
} from "@/lib/system/agendamento-mensagens";
import { MOTIVO_FORA_DA_JANELA } from "@/lib/system/espera-de-atualizacao";
import {
  MOTIVO_ADIADO_RUN_EM_CURSO,
  MOTIVO_DISPENSA_JA_INSTALADA,
  avaliarElegibilidade,
  codigoRegistradoNaEspera,
  motivoDaRecusa,
  type VersaoDoServidor,
} from "@/lib/system/pedido-de-atualizacao";
import { newerOfficialRelease } from "@/lib/system/runtime-identity";
import { isRunStale } from "@/lib/system/update-run";

import {
  ANTECEDENCIA_MAXIMA_MS,
  ANTECEDENCIA_MINIMA_MS,
  ATRASO_TOLERADO_MS,
  type AgendamentoCancelado,
  type AgendamentoCriado,
  type AgendamentoDaTela,
  type AvisoDaAtualizacao,
  type CorpoDoAgendamento,
  type FaseDoAviso,
  type RespostaDoAviso,
  type StatusDoAgendamento,
} from "@/lib/system/agendamento-contrato";

// O contrato mora num módulo puro (o navegador o importa); quem já lia daqui segue lendo.
export { ANTECEDENCIA_MAXIMA_MS, ANTECEDENCIA_MINIMA_MS, ATRASO_TOLERADO_MS };
export type {
  AgendamentoCancelado,
  AgendamentoCriado,
  AgendamentoDaTela,
  AvisoDaAtualizacao,
  CorpoDoAgendamento,
  FaseDoAviso,
  RespostaDoAviso,
  StatusDoAgendamento,
};

// ── O retrato lido do banco ──────────────────────────────────────────────────

export interface LinhaDoAgendamento {
  id: string;
  status: StatusDoAgendamento;
  scheduled_at: string;
  created_at: string;
  to_version: string;
  deferred_reason: string | null;
  run_id: string | null;
}

export interface LinhaDoRun {
  status: string;
  dispatched_at: string;
  scheduled_for: string | null;
  log_tail: string | null;
}

/** O agendamento que ainda importa e o run dele, quando já nasceu. */
export interface RetratoDoAgendamento {
  agendamento: LinhaDoAgendamento;
  run: LinhaDoRun | null;
}

const COLUNAS_DO_AGENDAMENTO =
  "id, status, scheduled_at, created_at, to_version, deferred_reason, run_id";

/**
 * Lê o agendamento que ainda importa: o `scheduled` (no máximo um) ou o
 * `dispatched` mais recente CUJO run segue em curso. Qualquer outra coisa —
 * cancelado, dispensado, despachado com run já terminado — é história: `null`.
 *
 * Lança em falha de leitura: cada chamador decide o que fazer com o erro (o aviso
 * público degrada para "sem aviso"; a rota do admin responde 500).
 */
export async function lerAgendamentoAtivo(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<RetratoDoAgendamento | null> {
  const { data, error } = await db
    .from("system_update_schedules")
    .select(COLUNAS_DO_AGENDAMENTO)
    .in("status", ["scheduled", "dispatched"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const agendamento = data as LinhaDoAgendamento;
  if (agendamento.status === "scheduled") return { agendamento, run: null };

  if (!agendamento.run_id) return null;
  const { data: run, error: runError } = await db
    .from("system_update_runs")
    .select("status, dispatched_at, scheduled_for, log_tail")
    .eq("id", agendamento.run_id)
    .maybeSingle();
  if (runError) throw new Error(runError.message);
  if (!run) return null;
  const linha = run as LinhaDoRun;
  // Run terminal (ou vencido) = a atualização acabou: não há mais o que avisar.
  if (linha.status !== "dispatched" || isRunStale(linha.dispatched_at, now, linha.scheduled_for)) {
    return null;
  }
  return { agendamento, run: linha };
}

// ── O cálculo do aviso ───────────────────────────────────────────────────────

const iso = (valor: string | number | Date): string => new Date(valor).toISOString();

/**
 * O aviso que a tela mostra, a partir do retrato do agendamento. Função pura.
 *
 *  - `agendada`: o agendamento está `scheduled` e o horário ainda não passou de
 *    `ATRASO_TOLERADO_MS`. Vencido além disso sem despacho, o aviso some: prometer
 *    um horário que já passou é pior que calar.
 *  - `em_andamento`: o agendamento foi despachado e o run segue `dispatched`
 *    (`lerAgendamentoAtivo` já descarta o terminal). Quando o run espera a janela
 *    de manutenção (`fora_da_janela`), o início previsto é o do run — o do
 *    agendamento já passou e mentiria.
 */
export function calcularAviso(
  retrato: RetratoDoAgendamento | null,
  now: Date,
): AvisoDaAtualizacao | null {
  if (!retrato) return null;
  const { agendamento, run } = retrato;
  const horario = Date.parse(agendamento.scheduled_at);
  if (Number.isNaN(horario)) return null;

  if (agendamento.status === "scheduled") {
    if (now.getTime() > horario + ATRASO_TOLERADO_MS) return null;
    return { inicio_previsto: iso(horario), fase: "agendada" };
  }

  if (agendamento.status !== "dispatched" || !run || run.status !== "dispatched") return null;
  const esperaAJanela = codigoRegistradoNaEspera(run.log_tail) === MOTIVO_FORA_DA_JANELA;
  const daJanela = run.scheduled_for ? Date.parse(run.scheduled_for) : NaN;
  const inicio = esperaAJanela && !Number.isNaN(daJanela) ? daJanela : horario;
  return { inicio_previsto: iso(inicio), fase: "em_andamento" };
}

/** Vencido há mais que a tolerância, sem despacho — o que o admin vê como atraso. */
export function agendamentoAtrasado(
  agendamento: Pick<LinhaDoAgendamento, "status" | "scheduled_at">,
  now: Date,
): boolean {
  if (agendamento.status !== "scheduled") return false;
  const horario = Date.parse(agendamento.scheduled_at);
  return !Number.isNaN(horario) && now.getTime() > horario + ATRASO_TOLERADO_MS;
}

/** O campo `schedule` do `GET /system/version` do admin. */
export function agendamentoDaTela(
  retrato: RetratoDoAgendamento | null,
  latestVersion: string,
  now: Date,
): AgendamentoDaTela | null {
  if (!retrato) return null;
  const { agendamento } = retrato;
  if (agendamento.status !== "scheduled" && agendamento.status !== "dispatched") return null;
  return {
    id: agendamento.id,
    scheduled_at: iso(agendamento.scheduled_at),
    to_version: agendamento.to_version,
    status: agendamento.status,
    deferred_reason: agendamento.deferred_reason ?? null,
    overdue: agendamentoAtrasado(agendamento, now),
    newer_version_available:
      Boolean(latestVersion) &&
      latestVersion !== agendamento.to_version &&
      newerOfficialRelease(agendamento.to_version, latestVersion) === true,
  };
}

/** O horário pedido está dentro dos limites? Devolve a frase do 422, ou `null`. */
export function recusaDoHorario(scheduledAt: Date, now: Date): string | null {
  const antecedencia = scheduledAt.getTime() - now.getTime();
  if (antecedencia < ANTECEDENCIA_MINIMA_MS) {
    return MENSAGEM_ANTECEDENCIA_MINIMA;
  }
  if (antecedencia > ANTECEDENCIA_MAXIMA_MS) {
    return MENSAGEM_ANTECEDENCIA_MAXIMA;
  }
  return null;
}

// ── O memo do aviso público ──────────────────────────────────────────────────

const TTL_MEMO_MS = 30_000;
type Memo = { readonly retrato: RetratoDoAgendamento | null; readonly expiraEm: number };
type EstadoGlobal = typeof globalThis & {
  __avisoDaAtualizacaoAgendada?: Memo;
  __geracaoAvisoDaAtualizacaoAgendada?: number;
};

/**
 * O aviso para qualquer usuário autenticado. Leitura memoizada por 30 s em
 * `globalThis` — o layout de `/app` o consulta em toda sessão, e uma consulta a
 * cada 30 s custa menos que uma por usuário. O memo guarda o RETRATO, não o aviso:
 * a fase muda com o passar do tempo (o atraso de 30 min) e é recalculada a cada
 * chamada com o relógio de agora.
 *
 * A geração impede que uma leitura em voo, iniciada antes de um PUT/DELETE/
 * despacho, ressuscite o valor antigo. Nunca rejeita: falha do banco vira "sem
 * aviso" e fica FORA do memo, para uma queda de transporte não virar fato por 30 s.
 */
export async function avisoDaAtualizacao(
  now: Date = new Date(),
): Promise<AvisoDaAtualizacao | null> {
  const global = globalThis as EstadoGlobal;
  const atual = global.__avisoDaAtualizacaoAgendada;
  if (atual && atual.expiraEm > now.getTime()) return calcularAviso(atual.retrato, now);
  const geracao = global.__geracaoAvisoDaAtualizacaoAgendada ?? 0;
  try {
    const retrato = await lerAgendamentoAtivo(createAdminClient(), now);
    if ((global.__geracaoAvisoDaAtualizacaoAgendada ?? 0) === geracao) {
      global.__avisoDaAtualizacaoAgendada = { retrato, expiraEm: now.getTime() + TTL_MEMO_MS };
    }
    return calcularAviso(retrato, now);
  } catch (erro) {
    logger.warn("[system/update/notice] leitura do agendamento falhou — sem aviso", {
      error: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}

/** Chamada por todo PUT, DELETE e despacho: o próximo aviso sai do banco. */
export function invalidarAvisoDaAtualizacao(): void {
  const global = globalThis as EstadoGlobal;
  global.__geracaoAvisoDaAtualizacaoAgendada =
    (global.__geracaoAvisoDaAtualizacaoAgendada ?? 0) + 1;
  delete global.__avisoDaAtualizacaoAgendada;
}

// ── O despacho (chamado pelo heartbeat) ──────────────────────────────────────

export type ResultadoDoDespacho =
  | { resultado: "nenhum" }
  | { resultado: "despachado"; run_id: string; schedule_id: string }
  | { resultado: "adiado"; motivo: string }
  | { resultado: "dispensado"; motivo: string };

/** Erro de banco que preserva o `code` do Postgres, para quem decide o nível do log. */
export class ErroDeBancoDoAgendamento extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = "ErroDeBancoDoAgendamento";
  }
}

function erroDoBanco(erro: { message: string; code?: string }): ErroDeBancoDoAgendamento {
  return new ErroDeBancoDoAgendamento(erro.message, erro.code);
}

/** O motivo da dispensa quando o autor do agendamento deixou de ser dono pleno. */
export const MOTIVO_DISPENSA_AUTOR_REVOGADO = "author_revoked";

interface AgendamentoVencido {
  id: string;
  scheduled_at: string;
  to_version: string;
  created_by: string | null;
  deferred_reason: string | null;
}

/** Grava o motivo do adiamento só quando ele mudou: o heartbeat bate a cada 5 minutos. */
async function registrarAdiamento(
  db: SupabaseClient,
  vencido: AgendamentoVencido,
  motivo: string,
): Promise<void> {
  if (vencido.deferred_reason === motivo) return;
  const { error } = await db
    .from("system_update_schedules")
    .update({ deferred_reason: motivo, deferred_at: new Date().toISOString() })
    .eq("id", vencido.id)
    .eq("status", "scheduled");
  if (error) {
    logger.warn("[system/agendamento] não consegui registrar o adiamento", {
      error: error.message,
    });
  }
}

/**
 * Dispensa o agendamento (`dismissed`) e audita. Só o heartbeat chama, então toda
 * dispensa leva `origin: "heartbeat"` (a do admin, `update_now`, audita na rota).
 */
async function dispensar(
  db: SupabaseClient,
  vencido: AgendamentoVencido,
  motivo: string,
  refusal: string,
  now: Date,
): Promise<ResultadoDoDespacho> {
  const { data: dispensado, error: erroDaDispensa } = await db
    .from("system_update_schedules")
    .update({ status: "dismissed", reason: motivo, resolved_at: now.toISOString() })
    .eq("id", vencido.id)
    .eq("status", "scheduled")
    .select("id")
    .maybeSingle();
  if (erroDaDispensa) throw erroDoBanco(erroDaDispensa);
  // Outro heartbeat (ou o admin) resolveu primeiro: não há mais o que fazer.
  if (!dispensado) return { resultado: "nenhum" };
  invalidarAvisoDaAtualizacao();
  await auditarDispensa(vencido, motivo, refusal);
  return { resultado: "dispensado", motivo };
}

async function auditarDispensa(
  vencido: AgendamentoVencido,
  motivo: string,
  refusal: string,
): Promise<void> {
  await audit({
    action: "system.update_schedule_dismissed",
    actorUserId: vencido.created_by,
    resourceType: "system_update_schedule",
    resourceId: vencido.id,
    metadata: {
      reason: motivo,
      refusal,
      origin: "heartbeat",
      scheduled_at: vencido.scheduled_at,
      to_version: vencido.to_version,
    },
    actingAsPlatformAdmin: true,
  });
}

/**
 * Despacha o agendamento vencido, se houver. Chamado pelo heartbeat, que passa o
 * que acabou de gravar em `system_version` (sem uma segunda leitura).
 *
 * A ORDEM: (1) há agendamento vencido? (2) a instalação ainda pode atualizar para a
 * versão travada? (3) há run em curso? (4) função SQL atômica. Lança em erro de
 * banco — quem chama decide; o heartbeat registra e segue, NUNCA vira 500.
 */
export async function despacharAgendamentoVencido(
  db: SupabaseClient,
  version: VersaoDoServidor,
  now: Date = new Date(),
): Promise<ResultadoDoDespacho> {
  const { data, error } = await db
    .from("system_update_schedules")
    .select("id, scheduled_at, to_version, created_by, deferred_reason")
    .eq("status", "scheduled")
    .lte("scheduled_at", now.toISOString())
    // O TETO de atraso: vencido além de `ATRASO_TOLERADO_MS` o agendamento segue
    // `scheduled` (o admin o vê como atrasado e decide), mas o heartbeat não o
    // despacha. O mesmo valor mora na função SQL (`interval '30 minutes'`): os dois
    // andam juntos.
    .gte("scheduled_at", new Date(now.getTime() - ATRASO_TOLERADO_MS).toISOString())
    .order("scheduled_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw erroDoBanco(error);
  if (!data) return { resultado: "nenhum" };
  const vencido = data as AgendamentoVencido;

  // A versão-alvo é a TRAVADA no agendamento, não a última release de hoje.
  const alvo = vencido.to_version || version.latest_version || "";
  const elegibilidade = avaliarElegibilidade(version, { alvo, exigeVersaoNova: true, now });
  if (!elegibilidade.elegivel) {
    const { recusa } = elegibilidade;
    const motivo = motivoDaRecusa(recusa);
    if (recusa.natureza === "transitoria") {
      await registrarAdiamento(db, vencido, motivo);
      return { resultado: "adiado", motivo };
    }
    // Permanente: a instalação não pode (personalizada) ou não precisa (versão já
    // instalada) atualizar. O agendamento é DISPENSADO com o motivo, para o admin ler.
    return dispensar(db, vencido, motivo, recusa.codigo, now);
  }

  // A versão TRAVADA precisa ser mais nova que a instalada, em qualquer status de
  // identidade (inclusive `legacy`, que a elegibilidade não compara): senão o
  // heartbeat instalaria um downgrade que ninguém pediu.
  if (
    vencido.to_version &&
    newerOfficialRelease(elegibilidade.current, vencido.to_version) !== true
  ) {
    return dispensar(db, vencido, MOTIVO_DISPENSA_JA_INSTALADA, "alvo_nao_mais_novo", now);
  }

  // Um run em curso adia o agendamento. O vencido (agente que não reportou o
  // desfecho a tempo) é fechado como a rota manual o fecha: sem isto, o índice
  // único parcial de `system_update_runs` travaria o agendamento para sempre.
  const { data: emCurso, error: erroDoRun } = await db
    .from("system_update_runs")
    .select("id, dispatched_at, scheduled_for")
    .eq("status", "dispatched")
    .order("dispatched_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroDoRun) throw erroDoBanco(erroDoRun);
  if (emCurso) {
    const run = emCurso as { id: string; dispatched_at: string; scheduled_for: string | null };
    if (!isRunStale(run.dispatched_at, now, run.scheduled_for)) {
      await registrarAdiamento(db, vencido, MOTIVO_ADIADO_RUN_EM_CURSO);
      return { resultado: "adiado", motivo: MOTIVO_ADIADO_RUN_EM_CURSO };
    }
    const { error: erroAoFechar } = await db
      .from("system_update_runs")
      .update({
        status: "failed",
        finished_at: now.toISOString(),
        log_tail:
          "Run abandonado: o agente do host não reportou o desfecho a tempo (agente parado ou travado).",
      })
      .eq("id", run.id)
      .eq("status", "dispatched");
    if (erroAoFechar) throw erroDoBanco(erroAoFechar);
  }

  const { data: saida, error: erroDaFuncao } = await db.rpc("fn_system_update_dispatch_schedule", {
    p_from_version: elegibilidade.current,
  });
  if (erroDaFuncao) throw erroDoBanco(erroDaFuncao);
  const resposta = (saida ?? {}) as {
    outcome?: string;
    run_id?: string;
    schedule_id?: string;
    reason?: string;
    created_by?: string | null;
    to_version?: string;
  };

  if (resposta.outcome === "dispatched" && resposta.run_id && resposta.schedule_id) {
    invalidarAvisoDaAtualizacao();
    await audit({
      action: "system.update_requested",
      actorUserId: resposta.created_by ?? null,
      resourceType: "system_update_run",
      resourceId: resposta.run_id,
      metadata: {
        from_version: elegibilidade.current,
        to_version: resposta.to_version ?? alvo,
        rollback: false,
        origin: "schedule",
        schedule_id: resposta.schedule_id,
      },
      actingAsPlatformAdmin: true,
    });
    return { resultado: "despachado", run_id: resposta.run_id, schedule_id: resposta.schedule_id };
  }
  if (resposta.outcome === "dismissed" && resposta.schedule_id) {
    // A função SQL já gravou `dismissed`/`author_revoked`: aqui só audita.
    invalidarAvisoDaAtualizacao();
    await auditarDispensa(
      { ...vencido, id: resposta.schedule_id },
      resposta.reason ?? MOTIVO_DISPENSA_AUTOR_REVOGADO,
      MOTIVO_DISPENSA_AUTOR_REVOGADO,
    );
    return { resultado: "dispensado", motivo: resposta.reason ?? MOTIVO_DISPENSA_AUTOR_REVOGADO };
  }
  if (resposta.outcome === "deferred" && resposta.reason) {
    return { resultado: "adiado", motivo: resposta.reason };
  }
  return { resultado: "nenhum" };
}

/**
 * O run pendente veio de um agendamento? O heartbeat usa isto para pular a espera
 * por uso (D4): quem agendou escolheu a hora, e esperar "o CRM ficar ocioso" desfaria
 * a escolha. A janela de manutenção do `.env` continua valendo — ela é do agente.
 * Falha de leitura = `false` (o lado conservador: espera por uso como sempre).
 */
export async function runVeioDeAgendamento(db: SupabaseClient, runId: string): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("system_update_schedules")
      .select("id")
      .eq("run_id", runId)
      .limit(1)
      .maybeSingle();
    if (error) {
      logger.warn("[system/agendamento] não consegui conferir a origem do run", {
        error: error.message,
      });
      return false;
    }
    return Boolean(data);
  } catch (erro) {
    logger.warn("[system/agendamento] conferir a origem do run falhou", {
      error: erro instanceof Error ? erro.message : String(erro),
    });
    return false;
  }
}
