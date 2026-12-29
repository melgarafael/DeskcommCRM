/**
 * Verificação humana do chat no site (Cloudflare Turnstile), DESLIGADA de fábrica.
 *
 * Só existe com as duas variáveis preenchidas (`TURNSTILE_SITE_KEY` e `TURNSTILE_SECRET_KEY`):
 * uma sem a outra trancaria todo visitante para fora, então vale como desligada. O serviço é
 * externo e recebe dado do navegador do visitante; por isso a janela só o carrega depois do
 * aceite do aviso, e nada disso acontece em instalação que não o ligou.
 *
 * O desafio é resolvido por um widget próprio do domínio do CRM. Quem limita os domínios é a
 * lista do widget na Cloudflare: o segredo daqui só valida token emitido por ele.
 */
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TEMPO_LIMITE_MS = 5000;

/** A `action` do widget da janela. Token de outro formulário do mesmo widget não serve aqui. */
export const ACAO_DO_CHAT = "webchat";

/** Por quanto tempo uma verificação vale para o visitante. */
export const VALIDADE_DA_VERIFICACAO_MS = 24 * 60 * 60 * 1000;

/** A chave pública do widget, ou `null` com a verificação desligada. */
export function chaveDaVerificacaoHumana(): string | null {
  const publica = env.TURNSTILE_SITE_KEY?.trim();
  const segredo = env.TURNSTILE_SECRET_KEY?.trim();
  return publica && segredo ? publica : null;
}

/**
 * O token do desafio é válido? Falha FECHADA: erro de rede, resposta fora do formato ou `action`
 * diferente valem como "não". O visitante pode tentar de novo; um robô não ganha passe livre.
 * O IP não vai no pedido: é opcional e seria mais um dado do visitante enviado para fora.
 */
export async function verificarHumano(
  token: string,
  fazerRequisicao: typeof fetch = fetch,
): Promise<boolean> {
  const segredo = env.TURNSTILE_SECRET_KEY?.trim();
  if (!segredo) return false;
  try {
    const resp = await fazerRequisicao(SITEVERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: segredo, response: token }),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!resp.ok) {
      // Segredo inválido e serviço fora do ar caem aqui: sem a linha, quem opera só vê todo
      // visitante barrado. `success: false` (desafio recusado) não loga, para não virar log por robô.
      logger.warn("webchat: verificação humana respondeu erro; o visitante foi recusado", {
        status: resp.status,
      });
      return false;
    }
    const dados = (await resp.json()) as { success?: unknown; action?: unknown } | null;
    return dados?.success === true && dados.action === ACAO_DO_CHAT;
  } catch (erro) {
    logger.warn("webchat: verificação humana não respondeu; o visitante foi recusado", {
      erro: erro instanceof Error ? erro.name : "desconhecido",
    });
    return false;
  }
}
