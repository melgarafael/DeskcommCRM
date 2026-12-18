/**
 * O CONTRATO do agendamento da atualização (backend → frontend): limites e tipos.
 *
 * Módulo PURO, sem import de servidor, de propósito: o painel do admin e a faixa
 * dos usuários rodam no navegador e precisam das mesmas constantes que a rota
 * valida. `lib/system/agendamento.ts` reexporta tudo daqui, então quem já
 * importava dele não muda.
 */

// ── Limites ──────────────────────────────────────────────────────────────────

/** Antecedência mínima do agendamento: o aviso precisa chegar a quem está logado. */
export const ANTECEDENCIA_MINIMA_MS = 30 * 60 * 1000;
/** Antecedência máxima: um agendamento esquecido por meses vira surpresa. */
export const ANTECEDENCIA_MAXIMA_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * O TETO de atraso do despacho: o heartbeat só despacha entre `scheduled_at` e
 * `scheduled_at + ATRASO_TOLERADO_MS`. Passado isso sem despacho (agente parado,
 * janela fechada) o agendamento segue `scheduled`, o aviso para de prometer o horário
 * e o admin vê `overdue` na tela dele; ele troca o horário ou cancela. O mesmo valor
 * está na função SQL `fn_system_update_dispatch_schedule` (`interval '30 minutes'`):
 * os dois andam juntos.
 */
export const ATRASO_TOLERADO_MS = 30 * 60 * 1000;

// ── Tipos do contrato (BACKEND → FRONTEND) ───────────────────────────────────

export type StatusDoAgendamento = "scheduled" | "dispatched" | "cancelled" | "dismissed";

/** `agendada`: ainda não começou. `em_andamento`: o run já nasceu e não terminou. */
export type FaseDoAviso = "agendada" | "em_andamento";

/** `GET /api/v1/system/update/notice` → `{ data: RespostaDoAviso }`. */
export interface AvisoDaAtualizacao {
  /** ISO UTC. Já corrigido pela janela de manutenção quando o run espera por ela. */
  inicio_previsto: string;
  fase: FaseDoAviso;
}
export interface RespostaDoAviso {
  aviso: AvisoDaAtualizacao | null;
}

/** `PUT /api/v1/system/update/schedule` → `{ data: AgendamentoCriado }`. */
export interface AgendamentoCriado {
  id: string;
  scheduled_at: string;
  to_version: string;
}

/** `DELETE /api/v1/system/update/schedule` → `{ data: AgendamentoCancelado }`. */
export interface AgendamentoCancelado {
  /** `false` quando não havia nada a cancelar (a chamada é idempotente). */
  cancelled: boolean;
}

/** `GET /api/v1/system/version` (ramo do admin) → campo `schedule`. */
export interface AgendamentoDaTela {
  id: string;
  scheduled_at: string;
  to_version: string;
  status: Extract<StatusDoAgendamento, "scheduled" | "dispatched">;
  /** Por que o despacho vencido foi adiado; `null` quando nada o impede. */
  deferred_reason: string | null;
  /** Vencido há mais de `ATRASO_TOLERADO_MS` sem ter despachado. */
  overdue: boolean;
  /** Há release mais nova que a versão travada no agendamento. */
  newer_version_available: boolean;
}

/** Corpo do `PUT`: `{ scheduled_at: ISO com offset }`. */
export interface CorpoDoAgendamento {
  scheduled_at: string;
}
