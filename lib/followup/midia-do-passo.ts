/**
 * A MÍDIA ANEXADA NO PRÓPRIO PASSO DO FOLLOW-UP (#5277, item 1).
 *
 * O passo de mensagem do follow-up manda imagem, vídeo, áudio ou documento
 * junto do texto desde a #2734/#2972 — mas só por URL: o campo da tela era um
 * `<Input type="url">`, e quem não tinha o arquivo publicado em algum lugar não
 * conseguia configurar o passo. Este módulo é o lado compartilhado do caminho
 * que fecha isso: a rota de upload, a tela do passo e os DOIS caminhos de envio
 * (`followup-turn.ts` e `enviar-texto-fixo.ts`) leem as regras daqui.
 *
 * ─── A régua de tipo é UMA, e é a do envio ──────────────────────────────────
 *
 * Não há tabela de MIME nem lista de extensões própria: `classificarMidiaComLegenda`
 * (`lib/messaging/media/midia-com-legenda.ts`) é a mesma função que decide o que
 * o passo pode enviar. Aqui só se recorta o TETO por tipo, com as constantes do
 * bucket/do WhatsApp que a Resposta rápida já usa (`lib/templates/midias.ts`) —
 * nenhum número novo, para a tela não prometer um arquivo que o canal recusa.
 *
 * ─── O caminho guardado é do bucket privado, e a URL sai no ENVIO ───────────
 *
 * O arquivo vai para o `whatsapp-media`, que é privado e é o mesmo bucket da
 * mídia das Respostas rápidas (#5764) e da campanha. Um link assinado NÃO pode
 * ser gravado no passo: a espera de um follow-up é de dias, e a assinatura morre
 * muito antes do disparo — o mesmo motivo que a Resposta rápida já documenta em
 * `lib/followup/midia-da-resposta-rapida.ts`. O passo guarda o CAMINHO
 * (`media_storage_path`) e quem assina é o envio, com a service role; a URL
 * colada à mão continua valendo como antes (`media_url`).
 *
 * ─── Quem LÊ confere a posse ────────────────────────────────────────────────
 *
 * O grafo é gravável por PATCH/import, e o caminho é só um texto. Sem a
 * conferência de prefixo, um grafo forjado assinaria o arquivo de OUTRA
 * organização e o entregaria ao contato desta — por isso `midiaDoPassoPertenceAOrganizacao`
 * roda na assinatura, e não só na rota que grava.
 */
import {
  classificarMidiaComLegenda,
  type TipoDeMidiaComLegenda,
} from "@/lib/messaging/media/midia-com-legenda";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import {
  BUCKET_DAS_MIDIAS,
  TAMANHO_MAXIMO_DA_MIDIA,
  TAMANHO_MAXIMO_DO_AUDIO,
  TAMANHO_MAXIMO_DO_VIDEO,
} from "@/lib/templates/midias";

/** O bucket da mídia do passo: o MESMO da Resposta rápida (#5764) e do atendimento. */
export const BUCKET_DA_MIDIA_DO_PASSO = BUCKET_DAS_MIDIAS;

/**
 * O prefixo do arquivo: `{org}/followups/<uuid>.<ext>`.
 *
 * Fica fora de `{org}/templates/` e de `{org}/prospecting/` de propósito: a
 * pasta é o que separa um arquivo do passo de um arquivo de Resposta rápida na
 * conferência de posse, e um passo que apontasse para o arquivo de um template
 * apagado perderia a mídia sem aviso.
 */
export const PASTA_DA_MIDIA_DO_PASSO = "followups";

/**
 * 24 h — a mesma validade da mídia da Resposta rápida e do material da
 * campanha: a mensagem pode esperar na fila do canal (ritmo, janela, número em
 * aquecimento) e quem baixa o arquivo é o provider, na entrega.
 */
export const VALIDADE_DA_URL_DA_MIDIA_DO_PASSO_S = 60 * 60 * 24;

/** A forma do arquivo que a rota grava — fechada, como a leitura confere. */
const FORMA_DO_ARQUIVO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

/** A extensão que a rota pode gravar: curta, alfanumérica e minúscula. */
const EXTENSAO_VALIDA = /^[a-z0-9]{1,8}$/;

/** O arquivo do passo, como o envio o prepara. O `type` é o do vocabulário do canal. */
export interface MidiaDoPasso {
  url: string;
  type: TipoDeMidiaComLegenda;
  mime: string;
}

/** O que o grafo guarda: a URL colada (retrocompat) ou o caminho do upload. */
export interface MidiaDoPassoGravada {
  media_url?: string;
  media_storage_path?: string;
}

/** Assina um caminho do bucket privado; `null` = o arquivo não está lá. */
export type AssinadorDaMidiaDoPasso = (caminho: string) => Promise<string | null>;

export type ResolucaoDaMidiaDoPasso =
  | { ok: true; midia: MidiaDoPasso | null }
  | { ok: false; motivo: string };

export const MOTIVO_ARQUIVO_DO_PASSO_SUMIU =
  "O arquivo anexado a este passo não está mais no Storage desta instalação — o texto não sai sozinho no lugar dele. Anexe o arquivo de novo no passo.";
export const MOTIVO_ARQUIVO_DO_PASSO_FORA_DA_ORGANIZACAO =
  "O arquivo anexado a este passo não pertence a esta empresa. Anexe o arquivo de novo no passo.";
export const MOTIVO_ARQUIVO_DO_PASSO_ILEGIVEL =
  "O arquivo anexado a este passo está gravado num formato que o envio não consegue ler. Anexe o arquivo de novo no passo.";

/**
 * O teto do arquivo DESTE tipo.
 *
 * Imagem 5 MB, áudio e vídeo 16 MB — os números do WhatsApp oficial, os mesmos
 * da Resposta rápida (`lib/templates/midias.ts`). Documento usa o teto do
 * bucket (50 MB), que é o mesmo do upload do Inbox: acima de qualquer um deles
 * quem recusa é o provider, depois de o arquivo já estar guardado.
 */
export function tamanhoMaximoDaMidiaDoPasso(tipo: TipoDeMidiaComLegenda): number {
  if (tipo === "image") return TAMANHO_MAXIMO_DA_MIDIA;
  if (tipo === "audio") return TAMANHO_MAXIMO_DO_AUDIO;
  if (tipo === "video") return TAMANHO_MAXIMO_DO_VIDEO;
  return MAX_MEDIA_BYTES;
}

/** A extensão do nome enviado, em minúsculas; `null` quando não é uma extensão. */
export function extensaoDoNome(nome: string): string | null {
  const pedaco = nome.split(".").pop() ?? "";
  if (pedaco === nome) return null;
  const extensao = pedaco.toLowerCase();
  return EXTENSAO_VALIDA.test(extensao) ? extensao : null;
}

/**
 * O caminho no bucket: `{org}/followups/<uuid>.<ext>`.
 *
 * O uuid e a extensão são gerados pela ROTA, nunca aceitos do cliente: é a
 * forma que a leitura confere na hora de assinar.
 */
export function caminhoDaMidiaDoPasso(organizationId: string, id: string, extensao: string): string | null {
  if (!EXTENSAO_VALIDA.test(extensao)) return null;
  return `${organizationId}/${PASTA_DA_MIDIA_DO_PASSO}/${id}.${extensao}`;
}

/** O caminho É desta organização, na forma que a rota grava? */
export function midiaDoPassoPertenceAOrganizacao(caminho: string, organizationId: string): boolean {
  const prefixo = `${organizationId}/${PASTA_DA_MIDIA_DO_PASSO}/`;
  if (!caminho.startsWith(prefixo)) return false;
  return FORMA_DO_ARQUIVO.test(caminho.slice(prefixo.length));
}

/** O caminho como URL: `classificarMidiaComLegenda` lê a extensão do `pathname`. */
function caminhoComoUrl(caminho: string): string {
  return `file:///${caminho.replace(/^\/+/, "")}`;
}

/**
 * O tipo COM QUE este arquivo pode sair, ou a recusa com o texto do motivo.
 *
 * Decide pela EXTENSÃO, nunca pelo `file.type` do navegador: o envio só tem o
 * caminho gravado (`resolverMidiaDoPasso`), então é a extensão que ele lê. Se o
 * upload aceitasse o tipo declarado, `.webm`/`video/webm` subiria com 201 e o
 * passo seria recusado dias depois, no disparo — a tela prometendo o que o
 * canal recusa.
 */
export function tipoDaMidiaDoPasso(
  caminhoOuNome: string,
): { ok: true; type: TipoDeMidiaComLegenda; mime: string } | { ok: false; motivo: string } {
  const comoUrl = caminhoOuNome.includes("/") ? caminhoComoUrl(caminhoOuNome) : `file:///${caminhoOuNome}`;
  const classificada = classificarMidiaComLegenda(comoUrl);
  if (!classificada.ok) return { ok: false, motivo: classificada.motivo };
  return { ok: true, type: classificada.type, mime: classificada.mime };
}

/**
 * O arquivo cabe no canal? Recusa com `code` e o texto que a tela mostra.
 *
 * A régua é uma só para a tela e para a rota: quem confere no `onChange` não
 * pode aceitar o que o upload recusaria, nem o contrário.
 */
export function tamanhoDaMidiaDoPassoAceito(
  tipo: TipoDeMidiaComLegenda,
  bytes: number,
): { ok: true } | { ok: false; code: "midia_do_passo_grande_demais"; motivo: string } {
  const teto = tamanhoMaximoDaMidiaDoPasso(tipo);
  if (bytes <= teto) return { ok: true };
  return {
    ok: false,
    code: "midia_do_passo_grande_demais",
    motivo:
      "O arquivo passa do tamanho máximo aceito para este tipo: imagem até 5 MB, áudio e vídeo até 16 MB e documento até 50 MB.",
  };
}

/**
 * O arquivo do passo, pronto para o envio — assinado no INSTANTE do envio.
 *
 * A ordem é a mesma da tela: caminho do upload vence a URL colada (quem sobe um
 * arquivo está trocando o anexo). Sem nenhum dos dois, o passo é de texto puro
 * e segue byte a byte como antes.
 */
export async function resolverMidiaDoPasso(
  organizationId: string,
  gravada: MidiaDoPassoGravada,
  assinar: AssinadorDaMidiaDoPasso = assinadorDoStorageDoPasso,
): Promise<ResolucaoDaMidiaDoPasso> {
  const caminho = (gravada.media_storage_path ?? "").trim();
  if (caminho !== "") {
    if (!midiaDoPassoPertenceAOrganizacao(caminho, organizationId)) {
      return { ok: false, motivo: MOTIVO_ARQUIVO_DO_PASSO_FORA_DA_ORGANIZACAO };
    }
    const classificada = tipoDaMidiaDoPasso(caminho);
    if (!classificada.ok) return { ok: false, motivo: MOTIVO_ARQUIVO_DO_PASSO_ILEGIVEL };
    const assinada = (await assinar(caminho))?.trim() ?? "";
    if (assinada === "") return { ok: false, motivo: MOTIVO_ARQUIVO_DO_PASSO_SUMIU };
    return {
      ok: true,
      midia: { url: assinada, type: classificada.type, mime: classificada.mime },
    };
  }

  const url = (gravada.media_url ?? "").trim();
  if (url === "") return { ok: true, midia: null };
  const classificada = classificarMidiaComLegenda(url);
  if (!classificada.ok) return { ok: false, motivo: classificada.motivo };
  return { ok: true, midia: { url, type: classificada.type, mime: classificada.mime } };
}

/**
 * O assinador de produção: service role, como o resto da leitura de mídia.
 *
 * `import` dinâmico de propósito — o cliente admin lê o ambiente no import, e
 * este módulo é importado pelo turno do agente (e pelos testes dele). O
 * ambiente só é tocado quando existe, de fato, um passo com arquivo a enviar.
 */
export const assinadorDoStorageDoPasso: AssinadorDaMidiaDoPasso = async (caminho) => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const { data, error } = await createAdminClient()
    .storage.from(BUCKET_DA_MIDIA_DO_PASSO)
    .createSignedUrl(caminho, VALIDADE_DA_URL_DA_MIDIA_DO_PASSO_S);
  if (error) return null;
  return data?.signedUrl?.trim() || null;
};
