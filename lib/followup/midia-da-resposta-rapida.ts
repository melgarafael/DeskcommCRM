/**
 * A MÍDIA DA RESPOSTA RÁPIDA ESCOLHIDA NO PASSO DO FOLLOW-UP (#5277, ponto 2).
 *
 * No modo Modelo o passo guarda só o `template_id` da Resposta rápida. O TEXTO
 * sempre saiu — e a imagem e o áudio dela, que existem na MESMA linha desde a
 * #2526/#2833 (`message_templates.midias`, 0643), ficavam para trás sem aviso:
 * quem montava a sequência achava que tinha escolhido texto + foto e o contato
 * recebia só o texto.
 *
 * ─── Por que a mídia é resolvida no ENVIO, e não no enfileiramento ─────────
 *
 * O passo é gravado no grafo como `template_id` (e o job guarda o mesmo id). Se
 * a mídia fosse copiada para o payload no enfileiramento, o job carregaria uma
 * decisão de horas antes — e uma URL assinada morre no meio do caminho, porque
 * a espera de um follow-up é de dias, não de minutos. Guardar a REFERÊNCIA e
 * resolver na hora do envio é o que mantém texto e arquivo vindo do mesmo
 * lugar, sempre frescos.
 *
 * ─── Por que URL ASSINADA, e não `media_storage_path` ──────────────────────
 *
 * O emissor que o Inbox usa (`sendMessageHandler`) só aceita
 * `media_storage_path` sob `{org}/{conversa}/` (`isMediaPathOwnedBy`): é posse
 * do arquivo PELA conversa. A mídia de uma Resposta rápida é uma só para todas
 * as conversas e mora sob `{org}/templates/{id}/`, então nunca está no prefixo
 * de conversa nenhuma. O caminho que resta é o que o material da campanha já
 * usa (`lib/prospecting/midia-da-abordagem.ts`): assinar a URL com a service
 * role e mandar por `media_url`, que é o MESMO emissor — a guarda anti-SSRF
 * reconhece a URL assinada do próprio Storage como entrega legítima. Nada de
 * caminho de envio novo.
 *
 * ─── O que este módulo NÃO decide ──────────────────────────────────────────
 *
 * Tipo, tamanho e quantidade continuam sendo da rota de upload e do CHECK do
 * banco (`lib/templates/midias.ts`). Aqui só se lê o que já está gravado — e o
 * que a Resposta rápida É (texto, imagem, áudio, e as combinações) continua
 * sendo a régua única do Inbox (`lib/inbox/resposta-rapida.ts`), importada, não
 * recopiada.
 */
import { midiaAceitaLegenda, type TipoDaMidiaEnviada } from "@/lib/messaging/media/enviar-como";
import { lerRespostaRapidaGravada } from "@/lib/inbox/resposta-rapida";
import type { TipoDeMidiaComLegenda } from "@/lib/messaging/media/midia-com-legenda";
import {
  BUCKET_DAS_MIDIAS,
  MAXIMO_DE_MIDIAS,
  ehMidiaDeAudio,
  ehMidiaDeVideo,
  mimeDaMidia,
  midiaPertenceAoTemplate,
  type MidiaDeTemplate,
} from "@/lib/templates/midias";

/**
 * 24 h — a mensagem pode ficar na fila do canal (ritmo, janela, número em
 * aquecimento) e quem baixa o arquivo é o PROVIDER, na entrega. É a mesma
 * validade do material da campanha e o mesmo motivo.
 */
export const VALIDADE_DA_URL_DA_MIDIA_DA_RESPOSTA_RAPIDA_S = 60 * 60 * 24;

/**
 * O que o envio precisa: a URL curta, o tipo do passo e o mime do arquivo. O
 * tipo é o MESMO vocabulário do passo com mídia (#2734/#2972), para o
 * `ChannelSendInput.media` receber o valor sem conversão.
 */
export type MidiaDoPasso = {
  url: string;
  /** `sticker` só no passo que pediu figurinha (`aplicarEnviarComo`). */
  type: TipoDaMidiaEnviada;
  mime: string;
  /** Vídeo como nota de vídeo — sem legenda, como o áudio. */
  comoNotaDeVideo?: true;
};

/** Assina um caminho do bucket privado; `null` = o arquivo não está lá. */
export type AssinadorDeMidiaDaResposta = (caminho: string) => Promise<string | null>;

export type PreparoDaMidiaDaResposta =
  | { ok: true; midias: MidiaDoPasso[] }
  | { ok: false; motivo: string };

export const MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL =
  "A mídia da Resposta rápida está gravada num formato que este passo não consegue ler. Abra a Resposta rápida, envie o arquivo de novo e escolha-a no passo outra vez.";

export const MOTIVO_MIDIA_DA_RESPOSTA_FORA_DO_MODELO =
  "A mídia da Resposta rápida aponta para um arquivo que não pertence a ela. Abra a Resposta rápida, envie o arquivo de novo e escolha-a no passo outra vez.";

export const MOTIVO_ARQUIVO_DA_RESPOSTA_SUMIU =
  "O arquivo da Resposta rápida não está mais no Storage desta instalação — a imagem, o vídeo ou o áudio não pôde ser preparado, e o texto não sai sozinho no lugar dele.";

/**
 * A coluna `midias` é `jsonb` gravável pelo PostgREST: quem LÊ confere, como em
 * todo o resto do caminho de mídia. Entrada que não é deste modelo é RECUSA de
 * configuração — assinar um caminho alheio entregaria arquivo de outra
 * organização ao contato.
 */
export function midiasDaRespostaRapida(
  valor: unknown,
  organizationId: string,
  templateId: string,
): { ok: true; midias: MidiaDeTemplate[] } | { ok: false; motivo: string } {
  if (valor === null || valor === undefined) return { ok: true, midias: [] };
  if (!Array.isArray(valor)) return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL };
  if (valor.length > MAXIMO_DE_MIDIAS) return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL };

  const midias: MidiaDeTemplate[] = [];
  for (const entrada of valor) {
    if (typeof entrada !== "object" || entrada === null || Array.isArray(entrada)) {
      return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL };
    }
    const { storage_path: caminho, media_mime: mime, media_size_bytes: tamanho } = entrada as Record<
      string,
      unknown
    >;
    if (typeof caminho !== "string" || caminho.trim() === "") {
      return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL };
    }
    if (!midiaPertenceAoTemplate(caminho, organizationId, templateId)) {
      return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_FORA_DO_MODELO };
    }
    if (typeof mime !== "string" || mime.trim() === "") {
      return { ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_ILEGIVEL };
    }
    const bytes = Number(tamanho ?? 0);
    midias.push({
      storage_path: caminho,
      media_mime: mime,
      media_size_bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    });
  }
  return { ok: true, midias };
}

/**
 * A régua da Resposta rápida + a assinatura de cada arquivo, na ordem gravada.
 *
 * Recusa (em vez de "manda só o texto") pela mesma razão do passo com mídia por
 * URL (#2734): o operador configurou um envio COM arquivo, e entregar outro
 * envio em silêncio é exatamente o defeito que a #5277 relata.
 */
export async function prepararMidiasDaRespostaRapida(
  assinar: AssinadorDeMidiaDaResposta,
  resposta: { body?: string | null; midias: readonly MidiaDeTemplate[] },
): Promise<PreparoDaMidiaDaResposta> {
  if (resposta.midias.length === 0) return { ok: true, midias: [] };

  const regra = lerRespostaRapidaGravada(resposta);
  if (!regra.ok) return { ok: false, motivo: regra.motivo };

  const midias: MidiaDoPasso[] = [];
  for (const entrada of resposta.midias) {
    const assinada = await assinar(entrada.storage_path);
    if (assinada === null || assinada.trim() === "") {
      return { ok: false, motivo: MOTIVO_ARQUIVO_DA_RESPOSTA_SUMIU };
    }
    midias.push({
      url: assinada.trim(),
      // O tipo sai do CAMINHO, nunca do `media_mime` da linha (regra da #2833).
      // O vídeo MP4 (#5277) é o terceiro tipo: sem este ramo ele sairia como
      // `image` e o canal recusaria — ou pior, tentaria enviá-lo como foto.
      type: ehMidiaDeAudio(entrada) ? "audio" : ehMidiaDeVideo(entrada) ? "video" : "image",
      mime: mimeDaMidia(entrada.storage_path),
    });
  }
  return { ok: true, midias };
}

/** Uma bolha do passo: o texto e, quando há, o arquivo que o carrega. */
export type BolhaDoPasso = { body: string; media?: MidiaDoPasso };

/**
 * AS BOLHAS DO PASSO — a legenda vai no PRIMEIRO arquivo que a aceita.
 *
 * Áudio não leva legenda em nenhum adaptador de canal (#3151), então uma
 * Resposta rápida só de áudio sai como TEXTO em bolha própria, seguida da nota
 * de voz — o texto não desaparece, que é o defeito original. Com imagem no meio,
 * o texto é a legenda da primeira imagem e os demais arquivos vão sem corpo,
 * na ordem gravada, como o Inbox já faz.
 *
 * `textoAntesDoAudio` é SÓ da Resposta rápida: o texto dela é conteúdo que o
 * operador escreveu para o cliente ler. No passo de áudio do NÓ (mídia por URL,
 * #2734) o texto é o que o editor exige e NÃO sai (#5475): continua uma bolha
 * só, com o corpo como legenda que o envio de voz descarta, como antes.
 *
 * Sem mídia nenhuma a lista é UMA bolha com o texto inteiro: o passo de texto
 * segue byte a byte como antes.
 */
export function bolhasDoPasso(
  texto: string,
  midias: readonly MidiaDoPasso[] = [],
  textoAntesDoAudio = false,
): BolhaDoPasso[] {
  if (midias.length === 0) return [{ body: texto }];
  // Áudio, figurinha e nota de vídeo não levam legenda (`midiaAceitaLegenda`).
  const indiceDaLegenda = midias.findIndex((midia) => midiaAceitaLegenda(midia));
  if (indiceDaLegenda === -1 && !textoAntesDoAudio) {
    return midias.map((media, indice) => ({ body: indice === 0 ? texto : "", media }));
  }
  if (indiceDaLegenda === -1) {
    const textoEmBolhaPropria = texto.trim() === "" ? [] : [{ body: texto }];
    return [...textoEmBolhaPropria, ...midias.map((media) => ({ body: "", media }))];
  }
  return midias.map((media, indice) => ({
    body: indice === indiceDaLegenda ? texto : "",
    media,
  }));
}

/**
 * O assinador de produção: service role, como o resto da leitura de mídia.
 *
 * `import` dinâmico de propósito — o cliente admin lê o ambiente no import, e
 * este módulo é importado pelo turno do agente e pelos testes dele. O ambiente
 * só é tocado quando existe, de fato, uma Resposta rápida com arquivo a enviar.
 */
export const assinadorDoStorage: AssinadorDeMidiaDaResposta = async (caminho) => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { data, error } = await createAdminClient()
    .storage.from(BUCKET_DAS_MIDIAS)
    .createSignedUrl(caminho, VALIDADE_DA_URL_DA_MIDIA_DA_RESPOSTA_RAPIDA_S);
  if (error) return null;
  return data?.signedUrl?.trim() || null;
};
