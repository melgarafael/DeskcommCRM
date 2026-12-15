/**
 * POST /api/v1/webhook-sources/[id]/sync-meta-leads — o "Sincronizar agora"
 * do formulário da Meta (gap G4).
 *
 * ═══ O QUE ESTA ROTA FAZ ═══
 *
 * A porta de PUSH (`webhooks/meta-lead-ads`) só alcança o lead no instante em
 * que a Meta avisa. O que aconteceu ANTES — um formulário publicado há
 * semanas, um token colado depois, uma entrega perdida — nunca tem aviso. É
 * isto que a varredura recupera, sob demanda: descobre os `leadgen_id` da
 * página na Graph API e os faz entrar pelo MESMO escritor canônico da porta
 * (`entradaDoLeadDoFormulario`), que já fecha a corrida de `leadgen_id`
 * (índice único `uniq_crm_leads_org_source_external`). O "Sincronizar agora"
 * nunca duplica o que o webhook já entrou.
 *
 * ═══ POR QUE É DE QUEM ADMINISTRA ═══
 *
 * A operação lê a página INTEIRA com o token que a fonte guardou (o mesmo que
 * o PATCH da fonte usa), e escreve leads no funil da organização. É a mesma
 * natureza de credencial do "Salvar página e token", e por isso o portão é
 * `admin` — o resto da fonte é `manager`.
 *
 * ═══ O QUE A ROTA NÃO FAZ ═══
 *
 * **Não inventa resposta.** A descoberta mora em `lib/leads/lead-ads/
 * sincronizacao.ts`, que devolve só o que a plataforma respondeu, com falha
 * nomeada. Um lead sem respostas não entra como card vazio. **Não duplica:**
 * os `leadgen_id` já escritos pela fonte são lidos ANTES e saltados na
 * varredura — e o índice único ainda fecha a corrida se dois cliques
 * chegarem juntos.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { traduzir } from "@/lib/i18n/dicionario";
import { entradaDoLeadDoFormulario, ORIGEM_DO_LEAD_ADS, type FonteDoLeadAds } from "@/lib/leads/lead-ads/entrada";
import { leadComRespostas, type LeadDoFormulario } from "@/lib/leads/lead-ads/payload";
import { varrerLeadsDaMeta, type LeadDescoberto } from "@/lib/leads/lead-ads/sincronizacao";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * A fonte completa, como o escritor canônico espera: funil e etapa da fonte.
 * O lead da varredura entra no MESMO funil do aviso — não num funil de
 * "sincronização" que não existe.
 */
async function fonteDaFonte(admin: ReturnType<typeof createAdminClient>, sourceId: string, organizationId: string): Promise<FonteDoLeadAds> {
  const { data } = await admin
    .from("webhook_sources")
    .select("id, name, default_pipeline_id, default_stage_id")
    .eq("id", sourceId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const linha = (data ?? null) as
    | { id: string; name: string | null; default_pipeline_id: string | null; default_stage_id: string | null }
    | null;
  return {
    id: sourceId,
    organizationId,
    nome: linha?.name ?? "Formulário da Meta",
    funilId: linha?.default_pipeline_id ?? "",
    etapaId: linha?.default_stage_id ?? "",
  };
}

/**
 * Os `leadgen_id` que esta fonte já escreveu, para a varredura não os
 * completar de novo. Adiantar a leitura economiza cota (uma chamada de cota
 * por lead); o índice único continua sendo a última linha.
 */
async function jaProcessadosDaFonte(admin: ReturnType<typeof createAdminClient>, sourceId: string): Promise<Set<string>> {
  const { data, error } = await admin
    .from("crm_leads")
    .select("external_id")
    .eq("webhook_source_id", sourceId)
    .eq("source", ORIGEM_DO_LEAD_ADS);
  if (error) throw error;
  const ids = new Set<string>();
  for (const linha of data ?? []) {
    const externo = (linha as { external_id: string | null }).external_id;
    if (externo) ids.add(externo);
  }
  return ids;
}

/**
 * Um lead descoberto vira o `LeadDoFormulario` que o escritor canônico espera.
 * A identidade (nome, telefone, e-mail) sai das respostas, pela MESMA régua da
 * porta (`leadComRespostas`); os ids de anúncio que a listagem não traz ficam
 * `null` — sem inventar.
 */
function leadDescobertoViraFormulario(descoberto: LeadDescoberto, pageId: string): LeadDoFormulario {
  const base: LeadDoFormulario = {
    leadgenId: descoberto.leadgenId,
    pageId,
    formId: descoberto.formId,
    adId: null,
    adgroupId: null,
    campaignId: null,
    criadoEm: descoberto.criadoEm,
    // A varredura mede a idade pelo instante da varredura, não do aviso: não
    // há "entrega" que se atrase — é o lead descoberto agora, de propósito.
    entradaEm: null,
    nome: null,
    telefone: null,
    email: null,
    respostas: descoberto.respostas,
    campos: {},
  };
  return leadComRespostas(base, descoberto.respostas);
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  const authz = await requireRole("admin", { requestId, resource: "webhook_sources" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org: activeOrg } = authz;
  const admin = createAdminClient();

  const { data: source, error: fonteErr } = await admin
    .from("webhook_sources")
    .select("id, meta_page_id, meta_page_token_encrypted")
    .eq("id", id)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();
  if (fonteErr) return fail("internal_error", fonteErr.message, 500, { requestId });
  if (!source) return fail("not_found", t("Fonte não encontrada."), 404, { requestId });

  const pagina = (source as { meta_page_id: string | null }).meta_page_id;
  const tokenCifrado = (source as { meta_page_token_encrypted: string | null }).meta_page_token_encrypted;
  if (!pagina) {
    return fail(
      "token_required",
      t("Ligue a página antes de sincronizar: é por ela que a varredura encontra os formulários."),
      422,
      { requestId },
    );
  }
  if (!tokenCifrado) {
    return fail(
      "token_required",
      t("Cole o token da página antes de sincronizar: a varredura lê os leads com ele."),
      422,
      { requestId },
    );
  }
  const token = await decryptWebhookSecret(admin, tokenCifrado);
  if (!token) {
    return fail(
      "token_indecifravel",
      t("O token da página não pôde ser lido nesta instalação. Rode o update.sh para gerar a chave de cifra e tente de novo."),
      422,
      { requestId },
    );
  }

  const fonte = await fonteDaFonte(admin, id, activeOrg.orgId);

  // A semente: o que a fonte já escreveu não é completado de novo. Falhar a
  // leitura não impede a varredura — o pior é cota a mais, e o índice único
  // ainda fecha a corrida.
  let jaProcessados = new Set<string>();
  try {
    jaProcessados = await jaProcessadosDaFonte(admin, id);
  } catch (erro) {
    logger.error("[lead-ads-sync] não foi possível ler os leads já escritos", {
      request_id: requestId,
      webhook_source_id: id,
      error: erro instanceof Error ? erro.message : String(erro),
    });
  }

  const varredura = await varrerLeadsDaMeta({ pageId: pagina, token }, { jaProcessados });
  if (!varredura.ok) {
    logger.warn("[lead-ads-sync] varredura não conseguiu ler a Meta", {
      request_id: requestId,
      webhook_source_id: id,
      motivo: varredura.motivo,
    });
    return fail(
      "sync_meta_leads_recusada",
      t("A Meta não devolveu os leads agora. Confira se o token ainda vale e se tem permissão de leitura de leads, e tente mais tarde."),
      422,
      { requestId, details: { motivo: varredura.motivo, detalhe: varredura.detalhe ?? null } },
    );
  }

  const leads: Array<{ leadgen_id: string; desfecho: string }> = [];
  for (const descoberto of varredura.leads) {
    const formulario = leadDescobertoViraFormulario(descoberto, pagina);
    try {
      const resultado = await entradaDoLeadDoFormulario(admin, fonte, formulario, requestId);
      leads.push({ leadgen_id: resultado.leadgenId, desfecho: resultado.desfecho });
    } catch (erro) {
      // A recusa já está na captura e no log; o status é o do erro, como na
      // porta — 200 aqui esconderia um funil apagado atrás de "sincronizado".
      if (erro instanceof ApiError) {
        return fail(erro.code, erro.message ?? "recusado", erro.status, { requestId });
      }
      throw erro;
    }
  }

  void audit({
    action: "webhook.source_meta_leads_synchronized",
    organizationId: activeOrg.orgId,
    resourceType: "webhook_source",
    resourceId: id,
    requestId,
    metadata: {
      varridos: varredura.leads.length,
      cortados: varredura.cortados,
      criados: leads.filter((l) => l.desfecho === "criado").length,
      duplicados: leads.filter((l) => l.desfecho === "duplicado").length,
    },
  });

  return ok(
    {
      sincronizado: true,
      varridos: varredura.leads.length,
      cortados: varredura.cortados,
      leads,
    },
    { requestId },
  );
}
