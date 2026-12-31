/**
 * O ENVIO QUE O TRANSPORTE ACEITOU E NINGUÉM CONFIRMOU (#5557, #5358).
 *
 * ─── O defeito, medido ──────────────────────────────────────────────────────
 *
 * O CRM grava `status = 'sent', ack = 0` quando o transporte ACEITA a mensagem:
 * é o que faz o envio normal (`app/api/v1/messages/_handler.ts`) e é o que faz o
 * reenvio do watchdog (`lib/agent-engine/edge/crm/session-reconciler.ts`). A
 * partir daí, quem move a linha é o aviso de entrega (`ack 1` = servidor do
 * WhatsApp, `2` = aparelho, `3` = lido). Num número que ficou mudo, o aviso
 * nunca chega: 21 envios aceitos, ack 0 para sempre, e nenhum deles aparece como
 * `sending` nem como `failed`.
 *
 * Por isso um detector que só olhe `sending`/`failed` NÃO enxerga o defeito —
 * foi o buraco que o mantenedor mediu no #5660. E por isso também não serve
 * contar "`sent` sem `delivered`": `ack 1` é confirmação do SERVIDOR, e durar
 * horas com o aparelho do cliente desligado é normal. O que denuncia a conexão
 * muda é `sent` com `ack` nulo ou `0` DEPOIS do prazo.
 *
 * ─── Um sinal só, para os dois detectores ───────────────────────────────────
 *
 * O #5405 (aviso de número mudo no agendamento) e o #5660 (restart da sessão
 * `WORKING` muda) olham a MESMA condição da #5358. Dois detectores com duas
 * cópias da régua divergem na primeira mudança — então a régua é esta, pura e
 * sem banco/rede, e cada um decide o que FAZER com o resultado.
 *
 * ─── Episódio, não histórico ────────────────────────────────────────────────
 *
 * Contar todo envio preso da janela transforma o passado em alarme eterno: o
 * número que voltou a entregar às 10h continuaria "mudo" pelos envios das 8h.
 * O episódio começa na ÚLTIMA confirmação (ou na última mudança de status da
 * conexão, ou no começo da janela — o que for mais recente), e só o que veio
 * DEPOIS disso conta.
 *
 * ─── Canal que não confirma entrega por mensagem não entra ──────────────────
 *
 * `ack` é uma coluna que só quem conversa com um transporte que reporta entrega
 * por mensagem preenche (`confirmaAckPorMensagem` em `./capabilities.ts`). Num
 * canal sem isso, `ack` fica nulo para sempre e o sinal acusaria todo envio —
 * falso alarme em massa, que ensina o operador a ignorar o alarme.
 */

/** O mesmo prazo de `recover-stuck-messages`: antes disso o ack ainda pode vir. */
export const PRAZO_DO_ACK_MS = 5 * 60_000;

/** Janela do sinal: mais velho que isto não é evidência do estado de agora. */
export const JANELA_DO_SINAL_MS = 60 * 60_000;

/** O que a linha de `messages` precisa trazer para a conta. */
export interface EnvioNoSinal {
  status: string | null;
  ack: number | null;
  created_at: string | null;
  /** `send_timeout` é a marca do `recover-stuck-messages`, não de recusa do canal. */
  error_code?: string | null;
}

/**
 * O transporte CONFIRMOU a entrega?
 *
 * `ack >= 1` é a única confirmação que existe: `1` diz que a mensagem chegou ao
 * servidor do WhatsApp (e pode ficar aí por horas com o aparelho desligado),
 * `2` e `3` dizem que o aparelho a recebeu/leu. `delivered`/`read` no `status`
 * valem o mesmo — são o resultado do mesmo aviso gravado por outro caminho.
 */
export function envioConfirmado(envio: EnvioNoSinal): boolean {
  if ((envio.ack ?? 0) >= 1) return true;
  return envio.status === "delivered" || envio.status === "read";
}

/**
 * O envio está SEM confirmação e já passou do prazo?
 *
 * Três formas de estar preso, e todas são o mesmo silêncio do transporte:
 *
 *   - `sent` com `ack` nulo/`0` — o caso da #5557: aceito e nunca confirmado;
 *   - `sending` mais velho que o prazo — o envio que nem chegou a sair;
 *   - `failed` com `send_timeout` — o que o `recover-stuck-messages` marcou
 *     depois de esperar o ack. Falha por outro motivo (recusa da plataforma,
 *     número inválido) NÃO é evidência de conexão muda.
 */
export function envioSemAck(
  envio: EnvioNoSinal,
  opcoes: { agoraMs: number; prazoMs?: number },
): boolean {
  const prazo = opcoes.prazoMs ?? PRAZO_DO_ACK_MS;
  const criado = Date.parse(envio.created_at ?? "");
  if (!Number.isFinite(criado)) return false;

  if (envio.status === "failed") return envio.error_code === "send_timeout";
  if (envio.status === "sending") return criado <= opcoes.agoraMs - prazo;
  if (envio.status === "sent") {
    if (envioConfirmado(envio)) return false;
    return criado <= opcoes.agoraMs - prazo;
  }
  return false;
}

/**
 * Onde começa o episódio atual — e é ele que limita a conta.
 *
 * O mais recente entre: a última confirmação de entrega, a última mudança de
 * status da conexão (um restart/reconexão abre episódio novo) e o começo da
 * janela. Um carimbo no futuro (relógio torto) não empurra o começo para
 * depois de agora.
 */
export function inicioDoEpisodio(entrada: {
  agoraMs: number;
  janelaMs?: number;
  ultimaConfirmacaoEm?: number | null;
  mudancaDeStatusEm?: number | null;
}): number {
  const janela = entrada.janelaMs ?? JANELA_DO_SINAL_MS;
  const candidatos = [entrada.agoraMs - janela, entrada.ultimaConfirmacaoEm, entrada.mudancaDeStatusEm]
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    .map((n) => Math.min(n, entrada.agoraMs));
  return candidatos.length > 0 ? Math.max(...candidatos) : entrada.agoraMs - janela;
}

export interface SinalDeEnvioSemAck {
  /** Quantos envios sem confirmação existem DENTRO do episódio. */
  enviosSemAck: number;
  /** Criação do mais antigo deles — o "desde HH:MM" do aviso — ou `null`. */
  desdeEm: number | null;
  /** A última confirmação vista nas linhas lidas, ou `null`. */
  ultimaConfirmacaoEm: number | null;
}

/**
 * A régua: recebe as linhas de `messages` da janela e devolve o sinal.
 *
 * `mudancaDeStatusEm` vem de `channel_sessions.last_status_change_at` — quem
 * tem a linha da sessão na mão passa; quem não tem deixa de fora.
 */
export function medirEnvioSemAck(
  envios: readonly EnvioNoSinal[],
  opcoes: {
    agoraMs: number;
    janelaMs?: number;
    prazoMs?: number;
    mudancaDeStatusEm?: number | null;
  },
): SinalDeEnvioSemAck {
  let ultimaConfirmacaoEm: number | null = null;
  for (const envio of envios) {
    if (!envioConfirmado(envio)) continue;
    const criado = Date.parse(envio.created_at ?? "");
    if (!Number.isFinite(criado)) continue;
    if (ultimaConfirmacaoEm === null || criado > ultimaConfirmacaoEm) ultimaConfirmacaoEm = criado;
  }

  const inicio = inicioDoEpisodio({
    agoraMs: opcoes.agoraMs,
    janelaMs: opcoes.janelaMs,
    ultimaConfirmacaoEm,
    mudancaDeStatusEm: opcoes.mudancaDeStatusEm,
  });

  let enviosSemAck = 0;
  let desdeEm: number | null = null;
  for (const envio of envios) {
    if (!envioSemAck(envio, { agoraMs: opcoes.agoraMs, prazoMs: opcoes.prazoMs })) continue;
    const criado = Date.parse(envio.created_at ?? "");
    if (criado < inicio) continue;
    enviosSemAck += 1;
    if (desdeEm === null || criado < desdeEm) desdeEm = criado;
  }

  return { enviosSemAck, desdeEm, ultimaConfirmacaoEm };
}