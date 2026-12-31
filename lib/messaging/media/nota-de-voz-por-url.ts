/**
 * Áudio por URL num canal `opus-only` → nota de voz no formato que o canal aceita (#3266).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * `lib/channels/capabilities.ts` declara `voiceNote: "opus-only"` para os canais
 * cuja API aceita a flag de nota de voz (`voiceNote: true` / `audio { voice:
 * true }`) mas **não converte**: eles exigem ogg/opus mono, e um `.mp3`
 * entregue com a flag chega ao destinatário como anexo de música, não como
 * bolha de voz. Até aqui ninguém lia essa capability no caminho de envio: o
 * `.mp3` colado na URL de uma ação de automação, de um passo de follow-up ou da
 * API saía intacto.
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
 * ─── E quando a CONVERSÃO falha ─────────────────────────────────────────────
 *
 * Aí o original segue, com um aviso no log — a regra de
 * `transcodificarNotaDeVoz`: um áudio que talvez não saia como bolha é melhor
 * que um envio que morre. Nem todo processo que envia tem ffmpeg (a imagem do
 * worker, que roda os follow-ups, não tem), e recusar ali calaria um passo
 * que antes saía como anexo.
 *
 * O áudio que JÁ é ogg/opus não é baixado nem reescrito: passa intacto, e a
 * URL original segue no envelope (compare bytes e duração, não só o mime — o
 * caminho curto é provado por teste).
 */
import { classificarMidiaComLegenda } from "./midia-com-legenda";
import { assertUrlDeMidiaSegura, ehUrlAssinadaDoProprioStorage } from "./url-de-midia-externa";
import { MAX_VOICE_BYTES } from "./voice-constants";
import { precisaTranscodificar, transcodificarNotaDeVoz } from "./voice-transcode";
import type { NotaDeVoz } from "@/lib/channels/types";
import { logger } from "@/lib/logger";
import { fetchDeSiteComDnsFixado } from "@/lib/prospecting/site-fetch";

/** Prazo do download: URL pendurada não pode prender o envio. */
export const PRAZO_DO_DOWNLOAD_MS = 15_000;

/**
 * Códigos das falhas de preparo. Viram o `error_code` do envio e o começo da
 * mensagem que o operador lê — nomeados para o motivo não sumir num 500.
 */
export type CodigoDeFalhaDoPreparo =
  | "audio_url_indisponivel"
  | "audio_url_grande"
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

/** Quantos desvios (3xx) ainda são "o mesmo link" (http→https, CDN). */
const MAXIMO_DE_SALTOS = 3;

function indisponivel(detalhe: string): FalhaAoPrepararAudioPorUrl {
  return new FalhaAoPrepararAudioPorUrl("audio_url_indisponivel", detalhe);
}

function grandeDemais(bytes: number): FalhaAoPrepararAudioPorUrl {
  return new FalhaAoPrepararAudioPorUrl(
    "audio_url_grande",
    `o arquivo da URL passa do teto (${bytes} bytes)`,
  );
}

/**
 * Um salto, sem seguir desvio. A URL assinada do próprio Storage é a exceção
 * da guarda e pode morar em rede local: fetch comum. Qualquer outra conecta nos
 * endereços que a guarda acabou de validar, sem segunda resolução de DNS.
 */
export function buscarUmSalto(alvo: string, signal: AbortSignal): Promise<Response> {
  if (ehUrlAssinadaDoProprioStorage(new URL(alvo))) {
    return fetch(alvo, { redirect: "manual", signal });
  }
  return fetchDeSiteComDnsFixado(alvo, { signal });
}

/** Lê o corpo aos poucos e PARA ao passar do teto — `Content-Length` é opcional. */
async function lerAteOTeto(resposta: Response, teto: number): Promise<Buffer> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return Buffer.alloc(0);
  const pedacos: Uint8Array[] = [];
  let recebido = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    recebido += value.byteLength;
    if (recebido > teto) {
      await leitor.cancel().catch(() => undefined);
      throw grandeDemais(recebido);
    }
    pedacos.push(value);
  }
  return Buffer.concat(pedacos);
}

/**
 * Baixa a mídia externa com prazo e teto, DENTRO do processo do app/worker.
 *
 * Quem baixa agora é o servidor, não o canal: a guarda de destino
 * (`assertUrlDeMidiaSegura`) roda em CADA salto, o desvio é seguido à mão, e a
 * conexão usa os endereços já validados. O teto vale pelo `Content-Length` e,
 * de novo, durante a leitura.
 */
export async function baixarMidiaExterna(url: string, teto = MAX_VOICE_BYTES): Promise<Buffer> {
  const signal = AbortSignal.timeout(PRAZO_DO_DOWNLOAD_MS);
  let alvo = url;
  for (let salto = 0; salto <= MAXIMO_DE_SALTOS; salto += 1) {
    try {
      await assertUrlDeMidiaSegura(alvo);
    } catch (erro) {
      throw indisponivel(`destino recusado (${erro instanceof Error ? erro.message : String(erro)})`);
    }
    let resposta: Response;
    try {
      resposta = await buscarUmSalto(alvo, signal);
    } catch (erro) {
      throw indisponivel(
        `não foi possível baixar a URL do áudio (${erro instanceof Error ? erro.message : String(erro)})`,
      );
    }
    const desvio = resposta.headers.get("location");
    if (resposta.status >= 300 && resposta.status < 400 && desvio) {
      await resposta.body?.cancel().catch(() => undefined);
      try {
        alvo = new URL(desvio, alvo).toString();
      } catch {
        throw indisponivel("a URL do áudio redirecionou para um endereço inválido");
      }
      continue;
    }
    if (!resposta.ok) {
      await resposta.body?.cancel().catch(() => undefined);
      throw indisponivel(`a URL do áudio respondeu ${resposta.status}`);
    }
    const declarado = Number(resposta.headers.get("content-length") ?? "");
    if (Number.isFinite(declarado) && declarado > teto) {
      await resposta.body?.cancel().catch(() => undefined);
      throw grandeDemais(declarado);
    }
    let bytes: Buffer;
    try {
      bytes = await lerAteOTeto(resposta, teto);
    } catch (erro) {
      if (erro instanceof FalhaAoPrepararAudioPorUrl) throw erro;
      throw indisponivel(`a leitura do áudio falhou (${erro instanceof Error ? erro.message : String(erro)})`);
    }
    if (bytes.length === 0) throw indisponivel("a URL do áudio devolveu arquivo vazio");
    return bytes;
  }
  throw indisponivel("a URL do áudio redireciona vezes demais");
}

/**
 * Prepara o áudio que chega por URL para o canal que o vai receber.
 *
 * Só age quando o canal declara `opus-only` E o arquivo não é ogg/opus — os
 * outros canais (`server-convert` do QR, `wav-only` do Instagram, `none`)
 * seguem o caminho de antes, sem download nem CPU. Falha de download ou de
 * gravação LANÇA `FalhaAoPrepararAudioPorUrl`: o envio morre antes do
 * `adapter.send`, com motivo. Falha de CONVERSÃO devolve o original e avisa.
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
    logger.warn("messages.send.audio_por_url_sem_conversao", { mime });
    return { convertido: false, url: pedido.url, mime };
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
