/**
 * O link assinado de mídia que vai ao NAVEGADOR — o ponto único de assinatura.
 *
 * Toda rota que devolve ao navegador um link do Storage para um arquivo de
 * conversa, de nota ou de negócio assina por aqui. A regra mora num lugar só:
 *
 *   · tipo da lista curta abaixo → o link abre o arquivo na aba, como sempre
 *     (foto, figurinha, áudio, vídeo e PDF, que é o que a tela mostra em linha);
 *   · qualquer outro tipo — inclusive o desconhecido e o ausente → o link sai
 *     com `download`, e o Storage responde `Content-Disposition: attachment`:
 *     o arquivo é baixado, não aberto.
 *
 * A lista é de PERMISSÃO, não de bloqueio: tipo novo cai no download até
 * alguém decidir que a tela o mostra. `<img>`, `<audio>` e `<video>` ignoram o
 * `Content-Disposition`, então baixar nunca quebra uma prévia — só muda o que
 * acontece quando a pessoa abre o endereço numa aba.
 *
 * O tipo gravado na linha (`media_mime`, `mime_type`) e o tipo do objeto no
 * Storage são registros separados, e nada garante que concordem; o Storage
 * serve pelo tipo do OBJETO, não pelo da linha nem pela extensão. Por isso só
 * abre na aba o que os DOIS dizem ser exibível — o tipo da linha e o do objeto
 * guardado (`info()`). Consulta que falha, objeto sem tipo ou divergência →
 * download. A consulta só acontece quando a linha já abriria na aba.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { urlAssinadaParaDownload } from "./download-com-nome";

const EXIBIDOS_EM_LINHA = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

/** O tipo abre na aba? `audio/*` e `video/*` sim; das imagens, só as raster comuns. */
export function exibivelEmLinha(mime: string | null | undefined): boolean {
  const base = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  return EXIBIDOS_EM_LINHA.has(base) || base.startsWith("audio/") || base.startsWith("video/");
}

type Bucket = Pick<ReturnType<SupabaseClient["storage"]["from"]>, "createSignedUrl" | "info">;

/** O tipo com que o objeto está guardado no Storage; `null` em qualquer falha (quem chama baixa). */
async function tipoDoObjeto(bucket: Bucket, caminho: string): Promise<string | null> {
  try {
    const { data } = await bucket.info(caminho);
    return data?.contentType ?? null;
  } catch {
    return null;
  }
}

/**
 * Assina `caminho` para o navegador. `baixar` pede o download mesmo de tipo
 * exibível (o botão "baixar" do cartão); `nome` só é usado quando o link sai
 * como download. Sem nome, o Storage nomeia pelo caminho do objeto.
 */
export async function assinarMidiaParaONavegador(
  bucket: Bucket,
  caminho: string,
  validadeS: number,
  midia: { mime: string | null | undefined; nome?: string | null; baixar?: boolean },
): Promise<{ url: string } | { erro: string }> {
  const baixar =
    midia.baixar === true ||
    !exibivelEmLinha(midia.mime) ||
    !exibivelEmLinha(await tipoDoObjeto(bucket, caminho));
  const nome = baixar ? midia.nome?.trim() || null : null;
  const { data, error } = await bucket.createSignedUrl(
    caminho,
    validadeS,
    baixar ? { download: nome ?? true } : undefined,
  );
  if (error || !data?.signedUrl) return { erro: error?.message ?? "url_assinada_vazia" };
  return { url: nome ? urlAssinadaParaDownload(data.signedUrl, nome) : data.signedUrl };
}
