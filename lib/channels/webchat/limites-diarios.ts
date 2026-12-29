/**
 * Os tetos DIÁRIOS do chat no site: o que limita o gasto de IA quando alguém automatiza mensagens.
 *
 * O teto por conversa (`teto_anonimo`) não basta: sessão nova é conversa nova, e um e-mail
 * inventado tira o visitante dele. Aqui a conta é da conexão inteira, então trocar de sessão, de
 * contato ou de IP não a zera. Roda antes da ingestão, para a mensagem recusada não gerar nenhuma
 * chamada paga (a resposta e também o classificador de sentimento).
 *
 * O dia é o UTC (janela fixa do `checkRateLimit`).
 *
 * DESLIGADOS de fábrica: só valem com `WEBCHAT_LIMITES_DIARIOS=true`. Atrás de um proxy que esconde
 * o IP, visitantes diferentes dividiriam o mesmo balde, então quem opera liga sabendo disso.
 */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

import { TETO_DIARIO_PADRAO } from "./teto-diario";

const DIA_EM_SEGUNDOS = 24 * 60 * 60;

/** Por visitante: 100 mensagens por dia. */
export const LIMITE_DIARIO_POR_VISITANTE = 100;
/** Por IP, em cada conexão: 300 por dia. Folgado, porque um escritório inteiro sai por um IP só. */
export const LIMITE_DIARIO_POR_IP = 300;

/** A instalação ligou os tetos? Vale também para o de 60 por minuto por IP, na rota. */
export function limitesDiariosLigados(): boolean {
  return env.WEBCHAT_LIMITES_DIARIOS;
}

export interface EntradaDosLimitesDiarios {
  organizationId: string;
  channelSessionId: string;
  visitanteId: string;
  /** `null` = origem desconhecida: não conta por IP, para não juntar estranhos num balde só. */
  ip: string | null;
  /** `metadata.webchat.teto_diario`. Ausente = `TETO_DIARIO_PADRAO`. */
  tetoDaConexao: number | undefined;
}

/**
 * Conta a mensagem e diz se ela passa. Do balde mais estreito para o mais largo: quem estourou o
 * próprio limite não gasta a cota da conexão, que é de todos os visitantes.
 */
export async function dentroDosLimitesDiarios(e: EntradaDosLimitesDiarios): Promise<boolean> {
  const base = `webchat:dia:${e.channelSessionId}`;

  const visitante = await checkRateLimit(
    `${base}:visitante:${e.visitanteId}`,
    LIMITE_DIARIO_POR_VISITANTE,
    DIA_EM_SEGUNDOS,
  );
  if (!visitante.allowed) return false;

  if (e.ip !== null) {
    const ip = await checkRateLimit(`${base}:ip:${e.ip}`, LIMITE_DIARIO_POR_IP, DIA_EM_SEGUNDOS);
    if (!ip.allowed) return false;
  }

  const teto = e.tetoDaConexao ?? TETO_DIARIO_PADRAO;
  const conexao = await checkRateLimit(`${base}:conexao`, teto, DIA_EM_SEGUNDOS);
  // Uma linha por dia, no primeiro estouro: é o sinal para quem opera, não um log por recusa.
  if (conexao.count === teto + 1) {
    logger.warn("webchat: teto diário de mensagens da conexão atingido", {
      organization_id: e.organizationId,
      channel_session_id: e.channelSessionId,
      teto,
    });
  }
  return conexao.allowed;
}

/** Segundos até a virada do dia UTC, quando a contagem recomeça. */
export function segundosAteOFimDoDia(agora: Date): number {
  return DIA_EM_SEGUNDOS - (Math.floor(agora.getTime() / 1000) % DIA_EM_SEGUNDOS);
}
