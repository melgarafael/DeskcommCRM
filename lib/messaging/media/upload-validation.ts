/** Validação do upload outbound (Onda 2). Allowlist por categoria + cap MAX_MEDIA_BYTES. */
import { TIPO_GENERICO, tipoCanonico } from "@/lib/messaging/media/tipo-canonico";
import { nomeDeArquivoLimpo } from "@/lib/messaging/media/nome-de-arquivo";
import { recusaDeAnexoGrande } from "@/lib/messaging/media/types";

export type MessageKind = "image" | "video" | "audio" | "document";

/**
 * Leitura por service role: a organização vem da autorização no backend.
 * Os escritores também guardam PDFs em `{org}/{proposta}.pdf`, então não se
 * exige pasta de conversa. O SDK concatena o path na URL de sign/download:
 * recuse escapes e separadores ambíguos, sem normalizar para outro objeto.
 */
export function isMediaPathInOrganization(path: string, orgId: string): boolean {
  const segmentos = path.split("/");
  if (segmentos.length < 2 || segmentos[0] !== orgId) return false;
  if (/[%\\?#\p{Cc}]/u.test(path) || path.endsWith(" ")) return false;
  return segmentos.every((segmento) => segmento !== "" && segmento !== "." && segmento !== "..");
}

/**
 * Posse do objeto para envio: o path DEVE estar sob {org}/{conversation}/.
 *
 * Morava dentro do módulo de transporte do provider legado e não tinha nada a
 * ver com o canal: valida um path do NOSSO Storage, antes de qualquer coisa
 * tocar um provider. Ficar lá obrigava o handler de envio a importar do módulo
 * do provider — o acoplamento que o invariante 1 de
 * `docs/doctrine/restricao-de-canal.md` proíbe.
 */
export function isMediaPathOwnedBy(path: string, orgId: string, conversationId: string): boolean {
  const prefixo = `${orgId}/${conversationId}/`;
  if (!path.startsWith(prefixo)) return false;
  // #5034: o SDK cola o path na URL de assinatura, e a URL normaliza `%2e%2e` em `..`. A régua da
  // organização já recusa `%`, `?`, `#`, controle e espaço final — o que passa aqui é o que se assina.
  if (!isMediaPathInOrganization(path, orgId)) return false;
  // O prefixo sozinho não prova posse: `{org}/{conv}/../../{outra}/x` começa certo e,
  // se o Storage resolver o `..`, aponta para o arquivo de outra conversa ou organização.
  // Só segmento de nome comum depois do prefixo — nada de `..`, `.`, vazio ou barra invertida.
  const resto = path.slice(prefixo.length);
  if (resto.includes("\\")) return false;
  return resto.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/**
 * A mesma régua para o anexo do negócio (#3229): o objeto mora sob
 * `{org}/leads/{lead}/…` no `internal-media`. Quem assina ou remove com o
 * cliente admin confere isto antes — o banco também prende o caminho
 * (`crm_lead_attachments_storage_path_check`), e as duas camadas não se
 * substituem.
 */
export function isLeadAttachmentPathOwnedBy(path: string, orgId: string, leadId: string): boolean {
  return isMediaPathOwnedBy(path, orgId, `leads/${leadId}`);
}

/**
 * A allowlist de documentos do upload outbound — exportada porque o bucket do
 * material da empresa (#4129) promete a MESMA lista, e um teste de invariante
 * precisa comparar as duas sem uma terceira cópia.
 */
export const DOCUMENT_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
  "application/xml",
  "text/xml",
]);

/**
 * Alguns navegadores entregam um `File` de imagem com `type` vazio ou genérico,
 * apesar de o nome preservar uma extensão conhecida. Não é seguro aceitar uma
 * extensão qualquer: só recuperamos os formatos de imagem que o envio já
 * conhece, e mantemos o MIME declarado quando ele é específico.
 */
const MIME_DE_IMAGEM_PELA_EXTENSAO: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

export function mimeParaUpload(mimeDeclarado: string, nomeDoArquivo: string): string {
  // MIME específico volta na forma canônica, com o codec: a nota de voz do
  // Firefox depende do `codecs=opus` (ver voice-transcode.ts).
  const tipo = tipoCanonico(mimeDeclarado);
  if (tipo !== TIPO_GENERICO) return tipo;

  const extensao = nomeDoArquivo.trim().split(".").at(-1)?.toLowerCase() ?? "";
  return MIME_DE_IMAGEM_PELA_EXTENSAO[extensao] ?? TIPO_GENERICO;
}

/**
 * Classe de mídia a partir do MIME — o MESMO corte que a validação do upload
 * faz, exposto para o render.
 *
 * A nota interna (issue #1863, F3) guarda só o mime GRAVADO, sem coluna `type`
 * como `messages`: uma coluna que espelha esta função é coluna que pode divergir
 * da função. Quem renderiza o anexo da nota chama isto — e como é a mesma
 * função, um mime aceito no upload é necessariamente renderizado depois.
 *
 * `null` = mime que o upload NÃO aceita: quem renderiza cai em documento, que é
 * o fallback que sempre dá para baixar o arquivo.
 */
export function kindFromMime(mime: string): MessageKind | null {
  const base = tipoCanonico(mime).split(";")[0]!;
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("video/")) return "video";
  if (base.startsWith("audio/")) return "audio";
  if (DOCUMENT_MIMES.has(base)) return "document";
  return null;
}

/**
 * A recusa CURTA do envio (#6439).
 *
 * O menu "+ › Documento" aceita qualquer arquivo, como o WhatsApp — e por isso
 * a allowlist fechada (`DOCUMENT_MIMES`) deixa de decidir o que pode subir
 * QUANDO o upload chega marcado como `como_documento`: .odt, .rar, .heic,
 * .json e o que mais o operador escolher entram como documento. O único veto
 * que resta é o arquivo que o aparelho do cliente executa ou abre como página
 * (executável, script, HTML). A extensão entra porque o navegador manda
 * `application/octet-stream` — ou vazio — para um `.exe`, e o MIME sozinho
 * deixaria passar.
 *
 * SEM a marca vale a allowlist da `main`: a troca pela recusa curta fica
 * restrita ao + › Documento, e as outras portas (arrastar, colar, token, MCP,
 * nota interna) continuam recusando o que sempre recusaram.
 */
const EXTENSOES_RECUSADAS = new Set([
  // executáveis, instaladores e bibliotecas
  "exe", "msi", "msp", "msu", "com", "scr", "pif", "cpl", "dll", "sys", "drv", "ocx", "xll", "inf", "reg",
  "jar", "class", "app", "apk", "dmg",
  // scripts e atalhos que o aparelho abre como programa
  "bat", "cmd", "ps1", "ps2", "psm1", "psd1", "vbs", "vbe", "vb", "js", "mjs", "cjs", "jse", "wsf", "wsh",
  "hta", "sct", "htt", "jnlp", "sh", "bash", "zsh", "py", "pl", "rb", "php", "asp", "aspx", "jsp", "cgi",
  "lnk", "url", "scf", "msc", "chm", "appx", "msix",
  // páginas e vetores que o navegador executa (SVG carrega script)
  "html", "htm", "xhtml", "xht", "shtml", "mht", "mhtml", "svg", "svgz",
]);

const MIMES_RECUSADOS = new Set([
  "application/x-msdownload",
  "application/x-msdos-program",
  "application/x-dosexec",
  "application/vnd.microsoft.portable-executable",
  "application/x-executable",
  "application/x-mach-binary",
  "application/x-sh",
  "application/x-bat",
  "application/x-sharedlib",
  "application/java-archive",
  "application/x-msi",
  "application/x-powershell",
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/x-ms-installer",
  "application/x-shockwave-flash",
  "application/x-httpd-php",
  "application/x-php",
  "image/svg+xml",
  "application/vnd.android.package-archive",
  "application/x-apple-diskimage",
]);

function extensaoDoNome(nome: string | null | undefined): string {
  // A extensão sai do nome como ele chega ao cliente.
  const base = (nomeDeArquivoLimpo(nome) ?? "").split(/[\\/]/).pop() ?? "";
  const semFim = base.replace(/[.\s]+$/, "");
  const ponto = semFim.lastIndexOf(".");
  if (ponto < 0) return "";
  return semFim.slice(ponto + 1).toLowerCase();
}

type Ok = { ok: true; kind: MessageKind };
type Fail = { ok: false; code: "unsupported_media_type" | "payload_too_large" | "validation_failed"; message: string };

export interface OpcoesDeValidacaoDeMidia {
  /**
   * O arquivo veio do menu "+ › Documento" (#6439): vale a recusa curta
   * (executável/conteúdo ativo por MIME ou extensão) e qualquer outro tipo
   * entra como documento. Sem esta marca — arrastar, colar, token, MCP, nota
   * interna — vale a allowlist fechada da `main`.
   */
  comoDocumento?: boolean;
}

export function validateOutboundMedia(
  mime: string,
  sizeBytes: number,
  filename?: string | null,
  opcoes?: OpcoesDeValidacaoDeMidia,
): Ok | Fail {
  if (!sizeBytes || sizeBytes <= 0) {
    return { ok: false, code: "validation_failed", message: "Arquivo vazio." };
  }
  const recusa = recusaDeAnexoGrande(sizeBytes);
  if (recusa) return { ok: false, code: "payload_too_large", message: recusa };
  if (opcoes?.comoDocumento === true) {
    const base = (mime || "").split(";")[0]!.trim().toLowerCase();
    if (MIMES_RECUSADOS.has(base) || EXTENSOES_RECUSADAS.has(extensaoDoNome(filename))) {
      return { ok: false, code: "unsupported_media_type", message: "Tipo de arquivo não suportado." };
    }
    // Tipo que a allowlist antiga não nomeava ainda é arquivo: sai como documento.
    return { ok: true, kind: kindFromMime(mime) ?? "document" };
  }
  const kind = kindFromMime(mime);
  if (kind) return { ok: true, kind };
  return { ok: false, code: "unsupported_media_type", message: "Tipo de arquivo não suportado." };
}
