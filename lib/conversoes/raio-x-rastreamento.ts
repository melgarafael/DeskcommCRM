/**
 * Raio-X de UTMs e Cliques em Tempo Real (Configurações → Conversões → Diagnóstico).
 *
 * Lê os últimos 20 leads entrantes (WhatsApp e Webhook) da organização e avalia
 * com semáforo verde/amarelo/vermelho exatamente quais parâmetros chegaram
 * (`gclid`, `fbclid`/`fbc`, `utm_campaign`, `campaignid`, `google_customer_id`),
 * alertando na hora quando um anúncio está rodando sem sufixo de URL.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { lerIdentificadoresGoogle } from "@/lib/plataformas-de-anuncio/google/identificadores";
import {
  idDaContaGoogle,
  normalizarMetadadosGoogle,
} from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";

export const LIMITE_RAIO_X = 20;

export type SemaforoRastreamento = "verde" | "amarelo" | "vermelho";
export type CanalEntradaRaioX = "whatsapp" | "webhook";

export type MotivoRaioX =
  | "completo"
  | "sem_sufixo_de_url"
  | "falta_google_customer_id"
  | "utm_sem_clique"
  | "inferida_por_horario"
  | "sem_rastreamento";

export interface ParametrosRaioX {
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  fbclid: string | null;
  fbc: string | null;
  ctwaClid: string | null;
  utmCampaign: string | null;
  campaignId: string | null;
  googleCustomerId: string | null;
  utmSource: string | null;
}

export interface LeadRaioX {
  id: string;
  titulo: string;
  nomeContato: string | null;
  telefone: string | null;
  canal: CanalEntradaRaioX;
  criadoEm: string;
  semaforo: SemaforoRastreamento;
  motivo: MotivoRaioX;
  semSufixoDeUrl: boolean;
  parametros: ParametrosRaioX;
}

export interface ResumoRaioX {
  leads: LeadRaioX[];
  totais: {
    total: number;
    verde: number;
    amarelo: number;
    vermelho: number;
    semSufixoDeUrl: number;
  };
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor.trim() : null;
}

function registro(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : {};
}

/**
 * Mescla `lead.source_metadata` sobre `contact.source_metadata` preservando
 * valores não vazios de ambos (evita que chaves `null` do snapshot do negócio
 * apaguem parâmetros válidos gravados no contato).
 */
export function mesclarMetadados(
  leadMeta: unknown,
  contactMeta: unknown,
): Record<string, unknown> {
  const base = registro(contactMeta);
  const topo = registro(leadMeta);
  const resultado: Record<string, unknown> = { ...base };
  for (const [chave, valor] of Object.entries(topo)) {
    if (valor !== null && valor !== undefined && valor !== "") {
      resultado[chave] = valor;
    }
  }
  return resultado;
}

export function avaliarRastreamentoDoLead(
  meta: Record<string, unknown>,
  opcoes?: { exigirGoogleCustomerId?: boolean },
): {
  semaforo: SemaforoRastreamento;
  motivo: MotivoRaioX;
  semSufixoDeUrl: boolean;
  parametros: ParametrosRaioX;
} {
  const adPlatform = texto(meta.ad_platform);
  const adSourceId = texto(meta.ad_source_id);
  const adClickSource = texto(meta.ad_click_source);

  const gclid =
    texto(meta.gclid) ??
    (adPlatform === "google_ads" && !texto(meta.gbraid) && !texto(meta.wbraid) ? adSourceId : null);
  const gbraid = texto(meta.gbraid);
  const wbraid = texto(meta.wbraid);

  const fbclid = texto(meta.fbclid);
  const fbc = texto(meta.fbc);
  const ctwaClid =
    adPlatform === "meta_ads" && adClickSource !== "site" ? adSourceId : null;

  const utmCampaign = texto(meta.utm_campaign);
  const campaignId =
    texto(meta.google_campaign_id) ?? texto(meta.campaign_id) ?? texto(meta.campaignid);
  const googleCustomerId = texto(meta.google_customer_id);
  const utmSource = texto(meta.utm_source);
  const inferidaPorHorario = meta.origem_inferida_por === "horario";

  const parametros: ParametrosRaioX = {
    gclid,
    gbraid,
    wbraid,
    fbclid,
    fbc,
    ctwaClid,
    utmCampaign,
    campaignId,
    googleCustomerId,
    utmSource,
  };

  // O semáforo usa as MESMAS réguas do envio (lib/conversoes/leitura-da-atribuicao.ts):
  // macro não resolvida ({gclid}, {campaignid}) não conta como chegou, e a conta do
  // clique é só a chave canônica `google_customer_id`. Os nulos saem antes porque o
  // schema dos identificadores usa `.optional()`, que recusa null.
  const idsGoogle = lerIdentificadoresGoogle(
    Object.fromEntries(Object.entries({ gclid, gbraid, wbraid }).filter(([, v]) => v != null)),
  );
  const campanhaGoogle = normalizarMetadadosGoogle(meta);
  const temContaGoogle = idDaContaGoogle.safeParse(meta.google_customer_id).success;

  const temCliqueGoogle = Boolean(idsGoogle);
  const temCliqueMetaPagina = Boolean(fbclid || fbc);
  const temCliqueCtwa = Boolean(ctwaClid);
  const temClique = temCliqueGoogle || temCliqueMetaPagina || temCliqueCtwa;
  const temCampanha = Boolean(campanhaGoogle.utm_campaign || campanhaGoogle.google_campaign_id);

  // Auto-tagging (gclid) ou clique de página (fbclid/fbc) sem utm_campaign nem campaignid
  // indica que o anúncio está rodando sem modelo de rastreamento / sufixo de URL.
  const semSufixoDeUrl = (temCliqueGoogle || temCliqueMetaPagina) && !temCampanha;

  if (!temClique && !temCampanha && !utmSource) {
    return {
      semaforo: "vermelho",
      motivo: "sem_rastreamento",
      semSufixoDeUrl: false,
      parametros,
    };
  }

  if (semSufixoDeUrl) {
    return {
      semaforo: "amarelo",
      motivo: "sem_sufixo_de_url",
      semSufixoDeUrl: true,
      parametros,
    };
  }

  if (temCliqueGoogle && opcoes?.exigirGoogleCustomerId && !temContaGoogle) {
    return {
      semaforo: "amarelo",
      motivo: "falta_google_customer_id",
      semSufixoDeUrl: false,
      parametros,
    };
  }

  if (!temClique && (temCampanha || utmSource)) {
    return {
      semaforo: "amarelo",
      motivo: inferidaPorHorario ? "inferida_por_horario" : "utm_sem_clique",
      semSufixoDeUrl: false,
      parametros,
    };
  }

  return {
    semaforo: "verde",
    motivo: "completo",
    semSufixoDeUrl: false,
    parametros,
  };
}

interface LinhaLeadBanco {
  id: string;
  title: string | null;
  source: string;
  source_metadata: unknown;
  created_at: string;
  contacts:
    | {
        name: string | null;
        phone_number: string | null;
        source: string | null;
        source_metadata: unknown;
      }
    | Array<{
        name: string | null;
        phone_number: string | null;
        source: string | null;
        source_metadata: unknown;
      }>
    | null;
}

function classificarCanal(leadSource: string, contactSource: string | null): CanalEntradaRaioX | null {
  if (leadSource === "webhook") return "webhook";
  if (leadSource === "whatsapp") return "whatsapp";
  if (leadSource === "automation" && contactSource === "whatsapp") return "whatsapp";
  return null;
}

export async function lerRaioXDeRastreamento(
  admin: SupabaseClient,
  organizationId: string,
  opcoes?: { exigirGoogleCustomerId?: boolean },
): Promise<ResumoRaioX> {
  const { data, error } = await admin
    .from("crm_leads")
    .select(
      "id, title, source, source_metadata, created_at, contacts(name, phone_number, source, source_metadata)",
    )
    .eq("organization_id", organizationId)
    .in("source", ["whatsapp", "webhook", "automation"])
    .order("created_at", { ascending: false })
    .limit(LIMITE_RAIO_X * 2);

  if (error) {
    throw new Error("Não foi possível ler os leads recentes para o raio-x de rastreamento.");
  }

  const leads: LeadRaioX[] = [];
  for (const row of (data ?? []) as unknown as LinhaLeadBanco[]) {
    const contato = Array.isArray(row.contacts) ? row.contacts[0] ?? null : row.contacts;
    const canal = classificarCanal(row.source, contato?.source ?? null);
    if (!canal) continue;

    const meta = mesclarMetadados(row.source_metadata, contato?.source_metadata);
    const avaliacao = avaliarRastreamentoDoLead(meta, opcoes);

    leads.push({
      id: row.id,
      titulo: texto(row.title) ?? texto(contato?.name) ?? texto(contato?.phone_number) ?? "Lead",
      nomeContato: texto(contato?.name),
      telefone: texto(contato?.phone_number),
      canal,
      criadoEm: row.created_at,
      ...avaliacao,
    });

    if (leads.length >= LIMITE_RAIO_X) break;
  }

  return {
    leads,
    totais: {
      total: leads.length,
      verde: leads.filter((l) => l.semaforo === "verde").length,
      amarelo: leads.filter((l) => l.semaforo === "amarelo").length,
      vermelho: leads.filter((l) => l.semaforo === "vermelho").length,
      semSufixoDeUrl: leads.filter((l) => l.semSufixoDeUrl).length,
    },
  };
}
