/**
 * A CHAVE DA TRAVA DE REPETIÇÃO É O QUE SAI — não o que o passo escreve (#5475).
 *
 * ─── O defeito medido ──────────────────────────────────────────────────────
 *
 * Num fluxo com vários passos de ÁUDIO, cada passo é uma mensagem de VOZ: o
 * transporte manda nota de voz SEM legenda (o conector não leva o texto), então o
 * `body` do passo — que o editor exige (`lib/followup/graph-schema.ts`) — não
 * chega ao cliente. Mesmo assim, a cadeia antes do envio julgava esse mesmo
 * `body` no gate `spinning` (`lib/agent-engine/guardrails/before-send.ts`) e o
 * gravava em `outbound_copies`. Resultado: três passos de áudio com o mesmo
 * texto-placeholder ("segue o áudio explicando") colidiam entre si, e o passo
 * era adiado com `mass_identical` antes de chegar ao conector — por um texto
 * que ninguém recebeu.
 *
 * ─── A régua ──────────────────────────────────────────────────────────────
 *
 * O que o cliente recebe no áudio é o ARQUIVO. Então é o arquivo que a trava
 * compara: áudios DIFERENTES com o mesmo texto deixam de colidir (não são
 * template repetido — a voz muda), e o MESMO áudio reenviado três vezes
 * continua sendo o que o gate existe para barrar: a mesma mensagem em massa.
 *
 * O prefixo `[audio]` separa o espaço das chaves de mídia do espaço dos textos:
 * um corpo que por acaso fosse igual à URL não colide com o passo de áudio.
 *
 * ═══ Por que áudio, figurinha e nota de vídeo ═══
 *
 * Imagem, vídeo e documento saem COM legenda (`sendImage`/`sendVideo`/
 * `sendFile` levam `caption`), então nesses o `body` de fato chega ao cliente e
 * continua sendo a chave — mudar isso seria liberar template repetido de
 * legenda, que é exatamente o blast que a trava barra.
 */
import { midiaAceitaLegenda, type TipoDaMidiaEnviada } from '@/lib/messaging/media/enviar-como';

/** O mínimo da mídia do passo que a chave precisa — só o tipo e o arquivo. */
export interface MidiaDaChaveDeCopia {
  type: TipoDaMidiaEnviada;
  url: string;
  /** Vídeo como nota de vídeo: sem legenda, então a chave é o arquivo (como no áudio). */
  comoNotaDeVideo?: boolean;
}

/**
 * A chave que o gate `spinning` compara E que o envio grava em `outbound_copies`.
 * Os dois lados usam ESTA função — chave de veto diferente da chave gravada
 * faria a janela mentir sobre o que saiu.
 */
export function chaveDaCopia(input: {
  /** O `body` do passo (legenda, quando a mídia a leva). */
  body: string;
  /** Mídia do passo, quando há. Ausente = texto puro. */
  midia?: MidiaDaChaveDeCopia | null;
}): string {
  const { body, midia } = input;
  if (midia != null && midia.type === 'audio') {
    // Nota de voz: o texto não vai junto, então a chave é o ARQUIVO. Sem o
    // `https://`: a isenção de link de pagamento da trava casa `https?://...pag|pix|...`
    // e isentaria para sempre um áudio chamado `como-pagar.ogg`.
    return `[audio] ${midia.url.trim().replace(/^https?:\/\//i, '')}`;
  }
  // Figurinha e nota de vídeo também saem SEM legenda (`midiaAceitaLegenda`): o
  // texto do passo não chega ao cliente, então a chave é o arquivo, pela mesma
  // razão do áudio. Prefixo próprio para não colidir com o espaço do áudio.
  if (midia != null && !midiaAceitaLegenda(midia)) {
    const espaco = midia.type === 'sticker' ? 'figurinha' : 'nota_de_video';
    return `[${espaco}] ${midia.url.trim().replace(/^https?:\/\//i, '')}`;
  }
  return body;
}
