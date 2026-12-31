/**
 * Guarda anti-SSRF do envio de mídia por `media_url`.
 *
 * Quem baixa o arquivo é o gateway de mensageria, de DENTRO da rede do
 * servidor: uma `media_url` apontando para 169.254.169.254 ou para um serviço
 * do compose faria o gateway buscar o endereço interno e entregar o conteúdo
 * ao contato. `media_url` chega pela API pública e pelas ferramentas MCP, então
 * não há "chamador confiável" a presumir.
 *
 * Uma exceção, e só uma: a URL ASSINADA pelo próprio Storage desta instalação
 * (`<NEXT_PUBLIC_SUPABASE_URL>/storage/v1/object/sign/…`). Assinar exige a
 * service role, então quem a tem recebeu-a do servidor; e ela é, por
 * construção, o endereço que o gateway já baixa no caminho de
 * `media_storage_path`. É por ela que sai o PDF da proposta — que num
 * self-host em `http://` ou em rede local nunca passaria na guarda externa.
 */
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { env } from "@/lib/env";
import { isMediaPathInOrganization } from "@/lib/messaging/media/upload-validation";

const PREFIXO_URL_ASSINADA = "/storage/v1/object/sign/";
const PREFIXOS_COMPARTILHADOS_WHATSAPP = ["campaigns/", "prospecting/", "followups/", "templates/"] as const;

export type ObjetoCompartilhadoDoStorage = {
  bucket: "whatsapp-media" | "propostas";
  path: string;
};

/**
 * A única exceção da guarda. Exportada para quem BAIXA a mídia no próprio
 * processo (`nota-de-voz-por-url.ts`): essa URL pode morar em rede local num
 * self-host, então não passa pelo fetch de DNS fixado — segue por fetch comum.
 */
export function ehUrlAssinadaDoProprioStorage(url: URL): boolean {
  let base: URL;
  try {
    base = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
  } catch {
    return false;
  }
  // `new URL` já normalizou `..`: `/storage/v1/object/sign/../../rest` não
  // chega aqui com o prefixo.
  return url.origin === base.origin && url.pathname.startsWith(PREFIXO_URL_ASSINADA);
}

/**
 * Extrai `{ bucket, path }` de uma URL assinada do próprio Storage quando ela
 * aponta para uma mídia compartilhada da organização (`campaigns/`, `prospecting/`,
 * `followups/`, `templates/` em `whatsapp-media`, ou `<org>/<arquivo>.pdf` em
 * `propostas`).
 *
 * Recusa pastas de conversa (`{org}/{conversationId}/...`), outras organizações,
 * outras origens, buckets privados de uso interno e qualquer escape de caminho.
 */
export function extrairObjetoCompartilhadoDoProprioStorage(
  mediaUrl: string,
  organizationId: string,
): ObjetoCompartilhadoDoStorage | null {
  if (!mediaUrl || !organizationId) return null;
  let url: URL;
  try {
    url = new URL(mediaUrl);
  } catch {
    return null;
  }
  if (!ehUrlAssinadaDoProprioStorage(url)) return null;

  const resto = url.pathname.slice(PREFIXO_URL_ASSINADA.length);
  const barra = resto.indexOf("/");
  if (barra <= 0) return null;

  const bucket = resto.slice(0, barra);
  if (bucket !== "whatsapp-media" && bucket !== "propostas") return null;

  const bruto = resto.slice(barra + 1);
  if (!bruto || bruto.startsWith("/") || bruto.includes("\\")) return null;

  const partes: string[] = [];
  for (const parteBruta of bruto.split("/")) {
    let parte: string;
    try {
      parte = decodeURIComponent(parteBruta);
    } catch {
      return null;
    }
    if (!parte || parte === "." || parte === ".." || parte.includes("/") || parte.includes("\\")) {
      return null;
    }
    partes.push(parte);
  }

  const path = partes.join("/");
  if (!isMediaPathInOrganization(path, organizationId)) return null;

  const relativo = path.slice(organizationId.length + 1);
  if (bucket === "whatsapp-media") {
    if (!PREFIXOS_COMPARTILHADOS_WHATSAPP.some((prefixo) => relativo.startsWith(prefixo))) {
      return null;
    }
    return { bucket, path };
  }

  // Bucket `propostas`: apenas `{org}/{proposta}.pdf` (sem subpastas).
  if (relativo.includes("/") || !relativo.endsWith(".pdf")) return null;
  return { bucket, path };
}

/** Lança `unsafe_url:*` quando a URL não pode ser entregue ao gateway. */
export async function assertUrlDeMidiaSegura(bruta: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    throw new Error("unsafe_url:invalid");
  }
  if (ehUrlAssinadaDoProprioStorage(url)) return;
  assertSafeOutboundUrl(bruta);
  await assertDestinoResolvidoSeguro(url.hostname);
}
