import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { fusoDaOrganizacao, somarDiasNoFuso } from "@/lib/propostas/data-no-fuso";
import { montarDadosDoDocumento } from "@/lib/propostas/documento/montar-dados";
import { lerNegocioDoDocumento } from "@/lib/propostas/documento/negocio-do-documento";
import { substituirVariaveisEmHtml } from "@/lib/propostas/documento/variaveis";
import { gerarPdfDoHtml } from "@/lib/propostas/html/pdf-do-html";
import { validarHtmlDoModelo } from "@/lib/propostas/html/validar-html";
import { incorporarRecursosDoHtml } from "@/lib/propostas/html/recursos";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscarPadroesDaOrganizacao } from "@/lib/propostas/padroes-da-organizacao";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { createClient } from "@/lib/supabase/server";

const schema = z.object({ lead_id: z.string().uuid(), layout_html: z.string().min(1).max(2 * 1024 * 1024) });

/** A prévia não grava modelo nem proposta e usa somente dados da organização ativa. */
export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Escolha um negócio e informe o HTML.", 422, { requestId });
  const authz = await requireRole("manager", { requestId, resource: "proposal_templates" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const html = validarHtmlDoModelo(parsed.data.layout_html);
  if (!html.ok) return fail("validation_failed", html.motivo, 422, { requestId });

  const db = await createClient();
  const orgId = authz.org.orgId;
  const { data: lead, error } = await db.from("crm_leads").select("id, contact_id")
    .eq("organization_id", orgId).eq("id", parsed.data.lead_id).maybeSingle();
  if (error) return fail("internal_error", "Não foi possível carregar o negócio.", 500, { requestId });
  if (!lead) return fail("not_found", "Negócio não encontrado.", 404, { requestId });
  const [consultaProposta, consultaContato, moeda, fuso, padroes] = await Promise.all([
    db.from("crm_proposals").select("*").eq("organization_id", orgId).eq("lead_id", lead.id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    lead.contact_id ? db.from("contacts").select("name, display_name").eq("organization_id", orgId).eq("id", lead.contact_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    moedaDaOrganizacao(db, orgId), fusoDaOrganizacao(db, orgId), buscarPadroesDaOrganizacao(db, orgId),
  ]);
  if (consultaProposta.error || consultaContato.error) return fail("internal_error", "Não foi possível montar a prévia.", 500, { requestId });
  const agora = new Date();
  const proposta = consultaProposta.data ?? {
    briefing_json: null, total_cents: 0, pricing_status: "missing", moeda,
    prazo_dias_uteis: null, valid_until: somarDiasNoFuso(agora, padroes.defaultValidDays, fuso), created_at: agora.toISOString(),
  };
  const negocio = await lerNegocioDoDocumento(db, orgId, lead.id, proposta.moeda);
  const dados = montarDadosDoDocumento({ ...proposta, codigo_documento: "Prévia — sem número" }, consultaContato.data, negocio?.dados ?? null, fuso);
  const preenchido = substituirVariaveisEmHtml(html.html, dados);
  try {
    const completo = await incorporarRecursosDoHtml(createAdminClient(), orgId, preenchido.textoRenderizado);
    const buffer = await gerarPdfDoHtml(completo);
    return comIdDaRequisicao(new Response(new Uint8Array(buffer), { headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" } }), requestId);
  } catch {
    return fail("internal_error", "Não foi possível gerar a prévia do PDF.", 500, { requestId });
  }
}
