/**
 * GET /api/v1/ads/meta/campaign-metrics — o gasto do anúncio cruza com o
 * resultado do CRM.
 *
 * Gap G6: o gasto da campanha vivia SÓ no Gerenciador de Anúncios, lido
 * ao vivo a cada abertura de tela — some com a cota, não é histórico, e
 * nunca foi juntado ao resultado. O cron `campaign-spend` fecha o dia em
 * `meta_campaign_metrics` (migration 9719) e é daqui que a tela lê: soma
 * as linhas do período e cruza com os negócios da organização que guardam
 * a campanha em `source_metadata` — CPL, CPQL, CPA e ROAS, que não
 * existiam antes.
 *
 * Read-only ⇒ sem audit (mesma regra de `metrics/attendants`). Piso
 * `manager`, como `campaigns`. Sessão OU token de servidor (`mcp:read`): a
 * organização vem da sessão ou da linha do token, nunca do query.
 *
 * Falha de credencial usa a tradução comum do eixo (`../_falha`) — 422
 * para "token da plataforma caiu", e NUNCA 401 (o 401 expulsaria do
 * login quem está autenticado, ver o cabeçalho do `_falha.ts`).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import {
  medirCampanhaDaMeta,
  type NegocioParaMedicao,
} from "@/lib/plataformas-de-anuncio/meta/gasto-de-campanha";
import { lerCredencialDeLeitura } from "@/lib/plataformas-de-anuncio/credenciais-de-leitura";
import { lerPaginado } from "@/lib/supabase/pagina";
import { createAdminClient } from "@/lib/supabase/admin";

import { respostaSemConexao } from "../_falha";

export const dynamic = "force-dynamic";

/** `YYYY-MM-DD`, o formato da coluna `dia` da tabela de gasto. */
const DATA = /^\d{4}-\d{2}-\d{2}$/;

const querySchema = z
  .object({
    from: z.string().regex(DATA, "data no formato AAAA-MM-DD").optional(),
    to: z.string().regex(DATA, "data no formato AAAA-MM-DD").optional(),
    account_id: z.string().regex(/^act_\d+$/, "conta no formato act_<id>").optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: "o início do período não pode ser depois do fim",
    path: ["from"],
  });

/** AAAA-MM-DD em UTC. */
function comoData(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Últimos 30 dias, terminando ONTEM — o dia corrente é incompleto e a
 * plataforma ainda reprocessa atribuição dele (mesma regra do
 * `periodoPadrao()` da rota de campanhas).
 */
function periodoPadrao(): { from: string; to: string } {
  const ontem = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const trintaDiasAtras = new Date(ontem.getTime() - 29 * 24 * 60 * 60 * 1000);
  return { from: comoData(trintaDiasAtras), to: comoData(ontem) };
}

/** O que a linha do funil carrega para o cruzamento — e de onde cada campo sai. */
interface LeadCru {
  source: string;
  source_metadata: unknown;
  custom_fields: unknown;
  status: string;
  value_cents: number | null;
  currency: string | null;
}

/** A linha do banco, crua — o formato que a leitura devolve. */
interface LinhaDeGastoCrua {
  account_id: string;
  campaign_id: string;
  campaign_name: string | null;
  spend_cents: number | null;
  currency: string;
  impressions: number | null;
  clicks: number | null;
  results: number | null;
  cost_per_result_cents: number | null;
  metrica_indicador: string | null;
}

/** O `source` do lead do formulário — mesmo vocabulário de `entrada.ts`. */
const ORIGEM_DO_LEAD_ADS = "meta_ads";

/**
 * `NegocioParaMedicao` a partir da linha do CRM.
 *
 * A campanha mora em `source_metadata.meta_lead_ads.campaign_id` — o
 * caminho de entrada do formulário (`lib/leads/lead-ads/entrada.ts`) que
 * grava o funil de prova. O "qualificado" do CPQL é o que o funil NÃO
 * desqualificou: `classificacao_inicial_status` vive em `custom_fields`
 * (o webhook grava em `mapped.custom_fields.classificacao_inicial_status`),
 * e é `desqualificado` apenas quando o valor é literalmente isso. Card sem
 * a chave segue não qualificado — a medição não inventa estado que o CRM
 * não registrou.
 */
function negocioDaLinha(linha: LeadCru): NegocioParaMedicao | null {
  if (linha.source !== ORIGEM_DO_LEAD_ADS) return null;

  const metadata = (linha.source_metadata ?? {}) as {
    meta_lead_ads?: { campaign_id?: string | null };
  };
  const campos = (linha.custom_fields ?? {}) as {
    classificacao_inicial_status?: string | null;
  };
  const campaignId = metadata.meta_lead_ads?.campaign_id ?? null;
  const classificado =
    campos.classificacao_inicial_status !== undefined &&
    campos.classificacao_inicial_status !== "desqualificado";

  return {
    campanhaId: campaignId,
    status: linha.status,
    classificado,
    valorCents: linha.value_cents,
    moeda: linha.currency,
  };
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ads_insights",
    role: "manager",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "ads_insights", requestId);
  if (teto) return teto;

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const padrao = periodoPadrao();
  const de = parsed.data.from ?? padrao.from;
  const ate = parsed.data.to ?? padrao.to;
  const contaId = parsed.data.account_id;

  const admin = createAdminClient();

  // A presença da credencial decide se a organização tem leitura para
  // expor; a falha de ausência é a mesma frase da tela de campanhas
  // (422, não 401 — ver o cabeçalho do `_falha`).
  const credencial = await lerCredencialDeLeitura(admin, authz.organizationId, "meta_ads");
  if (!credencial.ok) return respostaSemConexao(credencial.motivo, { requestId });

  // ── O gasto do período: as linhas gravadas pelo cron, no intervalo ──────
  // Paginado com contagem exata: a soma de `spend_cents` precisa do
  // conjunto inteiro, e o PostgREST corta em 1.000 por chamada. A ordem
  // `dia` + `campaign_id` é determinística, como a doutrinada em `pagina.ts`.
  const gastoLeitura = await lerPaginado<LinhaDeGastoCrua>((inicio, fim, contar) => {
    let consulta = admin
      .from("meta_campaign_metrics")
      .select(
        "account_id, campaign_id, campaign_name, spend_cents, currency, impressions, clicks, results, cost_per_result_cents, metrica_indicador",
        contar ? { count: "exact" } : undefined,
      )
      .eq("organization_id", authz.organizationId)
      .gte("dia", de)
      .lte("dia", ate)
      .order("dia", { ascending: true })
      .order("campaign_id", { ascending: true })
      .range(inicio, fim);
    if (contaId) consulta = consulta.eq("account_id", contaId);
    return consulta;
  });
  if (gastoLeitura.erro) {
    return fail("internal_error", "A leitura do gasto do período falhou.", 500, { requestId });
  }

  // ── O resultado do período: os negócios do funil que guardam a campanha ──
  const funilLeitura = await lerPaginado<LeadCru>(
    (inicio, fim, contar) =>
      admin
        .from("crm_leads")
        .select("source, source_metadata, custom_fields, status, value_cents, currency", {
          count: contar ? "exact" : undefined,
        })
        .eq("organization_id", authz.organizationId)
        .eq("source", ORIGEM_DO_LEAD_ADS)
        .gte("created_at", `${de}T00:00:00.000Z`)
        .lte("created_at", `${ate}T23:59:59.999Z`)
        .order("created_at", { ascending: true })
        .range(inicio, fim),
  );
  if (funilLeitura.erro) {
    return fail("internal_error", "A leitura do funil falhou.", 500, { requestId });
  }

  const snapshots = gastoLeitura.linhas.map(
    (linha) =>
      ({
        contaId: linha.account_id,
        campanhaId: linha.campaign_id,
        nome: linha.campaign_name,
        gastoCents: Number(linha.spend_cents ?? 0),
        moeda: linha.currency,
        impressoes: linha.impressions === null || linha.impressions === undefined
          ? null
          : Number(linha.impressions),
        cliques: linha.clicks === null || linha.clicks === undefined
          ? null
          : Number(linha.clicks),
        resultados: linha.results === null || linha.results === undefined
          ? null
          : Number(linha.results),
        custoPorResultadoCents:
          linha.cost_per_result_cents === null || linha.cost_per_result_cents === undefined
            ? null
            : Number(linha.cost_per_result_cents),
        metricaIndicador: linha.metrica_indicador,
      }) as Parameters<typeof medirCampanhaDaMeta>[0][number],
  );

  const negociosMedidos = funilLeitura.linhas
    .map(negocioDaLinha)
    .filter((n): n is NegocioParaMedicao => n !== null);

  const medicao = medirCampanhaDaMeta(snapshots, negociosMedidos);

  return ok(
    {
      campanhas: medicao.campanhas,
      totais: medicao.totais,
      periodo: { from: de, to: ate },
      account_id: contaId ?? null,
      lido_em: new Date().toISOString(),
      /**
       * Página de leitura cortada em 1.000: as contagens de `leads` /
       * `leadsQualificados` / `ganhos` (e a soma de `spend_cents`) estão
       * INCOMPLETAS quando o `true` sai. A tela avisa em vez de fingir.
       */
      funil_truncado: funilLeitura.truncado || null,
      gasto_truncado: gastoLeitura.truncado || null,
    },
    { requestId },
  );
}
