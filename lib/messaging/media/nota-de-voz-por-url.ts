/**
 * Áudio por URL num canal `opus-only` → nota de voz no formato que o canal aceita (#3266).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * `lib/channels/capabilities.ts` declara `voiceNote: "opus-only"` para
 * `meta_cloud`, `zernio` e `datafy`: a API aceita a flag de nota de voz
 * (`voiceNote: true` / `audio { voice: true }`) mas **não converte** — exige
 * ogg/opus mono, e um `.mp3` entregue com a flag chega ao destinatário como
 * anexo de música, não como bolha de voz. Até aqui ninguém lia essa capability
 * no caminho de envio: o `.mp3` colado na URL de uma ação de automação, de um
 * passo de follow-up ou da API saía intacto.
 *
 * ─── Por que a conversão mora AQUI, e não no adapter ────────────────────────
 *
 * O adapter é tradutor de formato, não preparador de mídia: baixar a URL,
 * rodar ffmpeg e reenviar os bytes para o Storage antes do envio é trabalho de
 * quem monta o envelope (`sendMessageHandler`), como os próprios adapters já
 * documentam ("a conversão é de quem prepara a mídia"). E a conversão do Inbox
 * mora em `transcodificarNotaDeVoz` (`./voice-transcode.ts`), chamada por
 * `gravarMidiaDaConversa` (`./upload-da-conversa.ts:151`) — este módulo
 * REAPROVEITA as duas, não inventa um segundo conversor nem um segundo caminho
 * de storage.
 *
 * ─── O que acontece quando a URL falha/expira ───────────────────────────────
 *
 * A URL é baixada ANTES de o envelope existir. Se o download falhar (404,
 * expirada, DNS, prazo), a conversão não acontece e o envio é RECUSADO com um
 * código legível — nada sai pela metade. A alternativa silenciosa seria pior:
 * mandar o `.mp3` original para um canal `opus-only` é exatamente o defeito da
 * issue, e o operador veria "enviado" com uma bolha de música no celular do
 * cliente.
 *
 * O áudio que JÁ é ogg/opus não é baixado nem reescrito: passa intacto, e a
 * URL original segue no envelope (compare bytes e duração, não só o mime — o
 * caminho curto é provado por teste).
 */
import { classificarMidiaComLegenda } from "./midia-com-legenda";
import { MAX_VOICE_BYTES } from "./voice-constants";
import { precisaTranscodificar, transcodificarNotaDeVoz } from "./voice-transcode";
import type { NotaDeVoz } from "@/lib/channels/types";

/** Prazo do download: URL pendurada não pode prender o envio. */
export const PRAZO_DO_DOWNLOAD_MS = 15_000;

/**
 * Códigos das falhas de preparo. Viram o `error_code` do envio e o começo da
 * mensagem que o operador lê — nomeados para o motivo não sumir num 500.
 */
export type CodigoDeFalhaDoPreparo =
  | "audio_url_indisponivel"
  | "audio_url_grande"
  | "audio_nao_convertido"
  | "audio_nao_guardado";

export class FalhaAoPrepararAudioPorUrl extends Error {
  constructor(
    readonly codigo: CodigoDeFalhaDoPreparo,
    detalhe: string,
  ) {
    super(`${codigo}: ${detalhe}`);
    this.name = "FalhaAoPrepararAudioPorUrl";
  }
}

/** O que o Storage devolveu: o caminho que o envio assina, e o mime GRAVADO. */
export interface AudioGravado {
  storagePath: string;
  mime: string;
}

export type ResultadoDoPreparo =
  /** Não precisou converter: o envelope segue com a URL e o mime originais. */
  | { convertido: false; url: string; mime: string }
  /** Virou nota de voz no Storage: o envio assina `storagePath`. */
  | { convertido: true; storagePath: string; mime: string };

export interface PedidoDeAudioPorUrl {
  url: string;
  /** O mime declarado pelo chamador; vazio ou genérico cai na extensão da URL. */
  mime: string;
  /** A capability `voiceNote` do canal que vai receber (ver `capabilitiesOf`). */
  notaDeVoz: NotaDeVoz;
}

export interface DependenciasDoPreparo {
  baixar: (url: string) => Promise<Buffer>;
  /**
   * Grava os bytes convertidos e devolve o caminho. A produção passa
   * `gravarMidiaDaConversa` — o MESMO gravador do upload do Inbox, com a
   * allowlist e o caminho `{org}/{conversa}/out-<uuid>.<ext>`.
   */
  gravar: (bytes: Buffer, mime: string) => Promise<AudioGravado>;
  /** Injetável como em `transcodificarNotaDeVoz`; o padrão é o conversor real. */
  transcodificar?: typeof transcodificarNotaDeVoz;
}

/**
 * O mime que vale para decidir a conversão.
 *
 * Um `audio/...` declarado vence (inclusive com parâmetros: a nota do Firefox
 * chega `audio/ogg;codecs=opus`). Declarado genérico (`application/octet-stream`)
 * ou ausente, a extensão da URL decide pela MESMA régua da mídia com legenda —
 * um `.mp3` colado à mão não pode escapar da conversão só porque o chamador não
 * mandou `media_mime`.
 */
export function mimeDeAudioDaUrl(url: string, mime: string): string {
  const base = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  if (base.startsWith("audio/")) return mime;
  // Genérico não diz nada: a régua da mídia com legenda lê a extensão, e é ela
  // que manda no `application/octet-stream` que a API manda sem mime.
  const declarado = base === "application/octet-stream" ? "" : mime;
  const classificada = classificarMidiaComLegenda(url, declarado);
  if (classificada.ok && classificada.type === "audio") return classificada.mime;
  return base || "application/octet-stream";
}

/**
 * Baixa a mídia externa com prazo e teto. Recusa ANTES de materializar bytes
 * acima do teto quando o `Content-Length` já denuncia — e de novo depois, porque
 * nem toda resposta o manda.
 */
export async function baixarMidiaExterna(url: string): Promise<Buffer> {
  let resposta: Response;
  try {
    resposta = await fetch(url, { signal: AbortSignal.timeout(PRAZO_DO_DOWNLOAD_MS) });
  } catch (erro) {
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_url_indisponivel",
      `não foi possível baixar a URL do áudio (${erro instanceof Error ? erro.message : String(erro)})`,
    );
  }
  if (!resposta.ok) {
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_url_indisponivel",
      `a URL do áudio respondeu ${resposta.status}`,
    );
  }
  const declarado = Number(resposta.headers.get("content-length") ?? "");
  if (Number.isFinite(declarado) && declarado > MAX_VOICE_BYTES) {
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_url_grande",
      `o áudio da URL passa do teto de nota de voz (${declarado} bytes)`,
    );
  }
  const bytes = Buffer.from(await resposta.arrayBuffer());
  if (bytes.length === 0) {
    throw new FalhaAoPrepararAudioPorUrl("audio_url_indisponivel", "a URL do áudio devolveu arquivo vazio");
  }
  if (bytes.length > MAX_VOICE_BYTES) {
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_url_grande",
      `o áudio da URL passa do teto de nota de voz (${bytes.length} bytes)`,
    );
  }
  return bytes;
}

/**
 * Prepara o áudio que chega por URL para o canal que o vai receber.
 *
 * Só age quando o canal declara `opus-only` E o arquivo não é ogg/opus — os
 * outros canais (`server-convert` do QR, `wav-only` do Instagram, `none`)
 * seguem o caminho de antes, sem download nem CPU. Falha de download,
 * conversão ou gravação LANÇA `FalhaAoPrepararAudioPorUrl`: o envio morre
 * antes do `adapter.send`, com motivo, em vez de sair no formato errado.
 */
export async function prepararAudioPorUrl(
  pedido: PedidoDeAudioPorUrl,
  deps: DependenciasDoPreparo,
): Promise<ResultadoDoPreparo> {
  const mime = mimeDeAudioDaUrl(pedido.url, pedido.mime);
  const ehAudio = mime.split(";")[0]!.trim().toLowerCase().startsWith("audio/");
  if (!ehAudio || pedido.notaDeVoz !== "opus-only" || !precisaTranscodificar(mime, true)) {
    return { convertido: false, url: pedido.url, mime };
  }

  let originais: Buffer;
  try {
    originais = await deps.baixar(pedido.url);
  } catch (erro) {
    if (erro instanceof FalhaAoPrepararAudioPorUrl) throw erro;
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_url_indisponivel",
      erro instanceof Error ? erro.message : String(erro),
    );
  }
  const transcodificar = deps.transcodificar ?? transcodificarNotaDeVoz;
  const convertido = await transcodificar({ buffer: originais, mime, notaDeVoz: true });
  if (!convertido.convertido) {
    // Converter falhou: mandar o original para um canal que exige opus entrega
    // anexo de música. Recusar com motivo é a única saída honesta.
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_nao_convertido",
      "não foi possível converter o áudio para ogg/opus",
    );
  }

  let gravado: AudioGravado;
  try {
    gravado = await deps.gravar(convertido.buffer, convertido.mime);
  } catch (erro) {
    if (erro instanceof FalhaAoPrepararAudioPorUrl) throw erro;
    throw new FalhaAoPrepararAudioPorUrl(
      "audio_nao_guardado",
      erro instanceof Error ? erro.message : String(erro),
    );
  }
  return { convertido: true, storagePath: gravado.storagePath, mime: gravado.mime };
}
