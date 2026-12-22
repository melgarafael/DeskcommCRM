/**
 * MediaSource do WAHA: baixa o binário hospedado pelo container WAHA.
 *
 * O webhook anuncia a mídia no endereço INTERNO do WAHA (ex.: localhost:3000
 * dentro do container, mapeado p/ 3030 no host). Por isso o endereço é SEMPRE
 * remontado sobre WAHA_API_BASE_URL: da URL anunciada sai só o caminho do
 * arquivo (`caminhoDoArquivo`), e ele tem de ser da sessão do próprio canal.
 */
import {
  MAX_MEDIA_BYTES,
  MediaTooLargeError,
  type FetchedMedia,
} from "@/lib/messaging/media/types";

const FETCH_TIMEOUT_MS = 30_000;

/**
 * O caminho do arquivo no WAHA, ou `null` quando a URL não é de um arquivo
 * daquela sessão.
 *
 * Os formatos são os do código do WAHA (`src/core/media`), iguais em todos os
 * engines, porque quem monta a URL é o armazenamento e não o engine:
 *   - disco e Postgres: `/api/files/<sessão>/<mensagem>.<ext>`
 *   - S3 servido pelo WAHA (`WAHA_S3_PROXY_FILES`): `/api/s3/<bucket>/<sessão>/<mensagem>.<ext>`
 *
 * O que vem antes de `/api/` é o subcaminho do WAHA_BASE_URL dele e é
 * descartado: o subcaminho que vale é o da nossa base. O `new URL` já resolveu
 * `..` e barra invertida; o que sobra codificado dentro de um segmento é
 * conferido depois de decodificar.
 */
function caminhoDoArquivo(mediaUrl: string, sessao: string): string | null {
  try {
    const m = /\/api\/(?:files|s3\/[^/]+)\/([^/]+)\/[^/]+$/.exec(new URL(mediaUrl).pathname);
    if (!m) return null;
    const segmentos = m[0].split("/").slice(1).map(decodeURIComponent);
    // `%` depois de decodificar é codificação dupla: nome de arquivo do WAHA não tem.
    if (segmentos.some((s) => s === "." || s === ".." || /[/\\%\p{Cc}]/u.test(s))) return null;
    return decodeURIComponent(m[1]!) === sessao ? m[0] : null;
  } catch {
    return null;
  }
}

export async function fetchWahaMedia(
  mediaUrl: string,
  /** Nome da sessão do canal dono da mensagem (`sessionRef` do adapter). */
  sessao: string,
  hintMime?: string | null,
): Promise<FetchedMedia> {
  const base = process.env.WAHA_API_BASE_URL?.replace(/\/+$/, "");
  const caminho = caminhoDoArquivo(mediaUrl, sessao);
  if (!base || !caminho) throw new Error("waha_media_untrusted_host");

  const apiKey = process.env.WAHA_API_KEY;
  const res = await fetch(`${base}${caminho}`, {
    headers: apiKey ? { "X-Api-Key": apiKey } : {},
    // O WAHA entrega o arquivo direto; um 3xx cai no `!res.ok` abaixo.
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`waha_media_${res.status}`);

  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_MEDIA_BYTES) throw new MediaTooLargeError();

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength > MAX_MEDIA_BYTES) throw new MediaTooLargeError();

  const mime = res.headers.get("content-type") || hintMime || "application/octet-stream";
  return { buffer, mime };
}
