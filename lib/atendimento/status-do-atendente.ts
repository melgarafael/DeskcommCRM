/**
 * O STATUS DO ATENDENTE — online, ausente ou offline (modelo do Umbler Talk).
 *
 * É uma LEITURA derivada de três fatos que já moram em `attendant_availability`,
 * não uma coluna nova:
 *
 *   | status    | quando                                                     |
 *   |-----------|------------------------------------------------------------|
 *   | ausente   | há motivo de ausência (`pause_reason`) — vence os outros   |
 *   | online    | de plantão agora (`estaDePlantao`) E com a tela aberta      |
 *   | offline   | todo o resto                                               |
 *
 * ─── O que este status NÃO faz ──────────────────────────────────────────────
 *
 * Ele não decide roteamento. Quem decide continua sendo `estaDePlantao`
 * (`lib/routing/eligibility.ts`). A ausência entra no roteamento por OUTRO
 * caminho, já existente: ficar ausente desliga `is_available` no banco
 * (gatilho da migration 9590), e plantão desligado não recebe conversa.
 *
 * E a presença (tela aberta) só muda o que é EXIBIDO. Fechar o navegador mostra
 * "offline", mas não desliga o plantão — a regra de `lib/atendimento/presenca.ts`
 * (presença nunca escreve na decisão) continua de pé.
 */
import type { AvailabilitySchedule } from "@/lib/schemas/routing";
import { estaDePlantao } from "@/lib/routing/eligibility";

export const STATUS_DO_ATENDENTE = ["online", "away", "offline"] as const;
export type StatusDoAtendente = (typeof STATUS_DO_ATENDENTE)[number];

/** Tamanho máximo do motivo — o mesmo CHECK da migration 9590. */
export const MOTIVO_DA_AUSENCIA_MAX = 80;

/** Sugestões de motivo oferecidas na tela. Texto livre também vale. */
export const MOTIVOS_SUGERIDOS = ["Almoço", "Intervalo", "Reunião", "Treinamento"] as const;

export interface EntradaDoStatus {
  isAvailable: boolean;
  schedule: AvailabilitySchedule | null | undefined;
  pauseReason: string | null | undefined;
  /** Sinal de presença já derivado no servidor (`estaPresente`). */
  presente: boolean;
}

export function statusDoAtendente(e: EntradaDoStatus, now: Date): StatusDoAtendente {
  if (e.pauseReason && e.pauseReason.trim().length > 0) return "away";
  if (e.presente && estaDePlantao({ isAvailable: e.isAvailable, schedule: e.schedule ?? undefined }, now)) {
    return "online";
  }
  return "offline";
}
