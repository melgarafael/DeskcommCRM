import { logger } from "@/lib/logger";
import { ipDoClienteParaInet } from "@/lib/http/ip-do-cliente";
import { navegadorDoCliente } from "@/lib/http/navegador-do-cliente";
import { normalizarUtm } from "@/lib/leads/origem-do-site";
import { mensagemComRef, utmsDoLink, type LinkRastreavel, type MetricasLink } from "./contrato";
export type { LinkRastreavel } from "./contrato";
import type { SupabaseClient } from "@supabase/supabase-js";
import { criarClickRef } from "../captura-de-clique";
import { lerIdentificadoresGoogle } from "../google/identificadores";
import { normalizarMetadadosGoogle } from "../google/metadados-da-campanha";
import { normalizarCookiesDoPixel } from "../meta/fbc";
import { textoSemRef, whatsAppUrl } from "../pagina-de-captura";

export async function listarLinks(admin: SupabaseClient, org: string): Promise<LinkRastreavel[]> {
  const links: LinkRastreavel[] = [];
  const tamanho = 1000;
  for (let inicio = 0; ; inicio += tamanho) {
    const { data, error } = await admin
      .from("ad_tracking_links")
      .select("id,organization_id,name,whatsapp_e164,message_template,use_case,utm,enabled")
      .eq("organization_id", org)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(inicio, inicio + tamanho - 1);
    if (error) throw new Error("Não foi possível ler os links.");
    const fatia = (data ?? []) as LinkRastreavel[];
    links.push(...fatia);
    if (fatia.length < tamanho) break;
  }
  return links;
}
export async function metricasLinks(admin: SupabaseClient, org: string): Promise<MetricasLink[]> {
  const metricas: MetricasLink[] = [];
  const tamanho = 1000;
  for (let inicio = 0; ; inicio += tamanho) {
    const { data, error } = await admin
      .rpc("fn_metricas_links_rastreaveis", { p_org: org })
      .order("link_id", { ascending: true })
      .range(inicio, inicio + tamanho - 1);
    if (error) throw new Error("Não foi possível ler as métricas dos links.");
    const fatia = (data ?? []) as MetricasLink[];
    metricas.push(...fatia);
    if (fatia.length < tamanho) break;
  }
  return metricas;
}
/** Falha da gravação perde atribuição, mas preserva o acesso ao atendimento. */
export async function destinoDoLink(
  admin: SupabaseClient,
  link: LinkRastreavel,
  search: URLSearchParams,
  headers?: Headers,
): Promise<string> {
  const entradas = Object.fromEntries(search.entries());
  const ids = lerIdentificadoresGoogle(entradas);
  const utm = utmsDoLink(link, search);
  const cookies = ids ? {} : normalizarCookiesDoPixel(entradas);
  // K5-ter (#5391): no link rastreável, IP e navegador só entram quando o
  // clique traz evidência de clique na Meta (`fbclid` na requisição ou `fbc`
  // válido). `fbp` sozinho é cookie de navegador e não indica clique; tráfego
  // orgânico, páginas sem `fbclid`/`fbc` ou Google por UTM sem auto-tag (mesmo
  // com `fbp`) seguem gravando ref e UTMs como antes, sem IP nem navegador.
  const temEvidenciaMeta = Boolean(!ids && (normalizarUtm(entradas).fbclid || cookies.fbc));
  const campos = ids
    ? {
        gclid: ids.gclid ?? null,
        gbraid: ids.gbraid ?? null,
        wbraid: ids.wbraid ?? null,
        query_raw: {
          // O nome do link é rótulo do CRM, não nome comprovado da campanha.
          // Para Google, só parâmetros explícitos atravessam ao contato/card.
          ...normalizarMetadadosGoogle({ ...link.utm, ...entradas }),
          ...ids,
        },
      }
    : {
        utm,
        query_raw: { ...utm, ...cookies },
        ...(temEvidenciaMeta
          ? {
              client_ip_address: headers ? ipDoClienteParaInet(headers) : null,
              client_user_agent: headers ? navegadorDoCliente(headers) : null,
            }
          : {}),
      };
  let ref = null;
  try {
    ref = await criarClickRef(
      admin,
      ids ? "google_ads_click_refs" : "meta_ads_click_refs",
      link.organization_id,
      { ...campos, tracking_link_id: link.id },
    );
  } catch {
    logger.error("[rastreio] captura indisponível", {
      organizationId: link.organization_id,
      linkId: link.id,
    });
  }
  return whatsAppUrl(
    link.whatsapp_e164,
    ref
      ? mensagemComRef(link.message_template).replaceAll("{token}", ref.token)
      : textoSemRef(mensagemComRef(link.message_template)),
  );
}
