/**
 * PATCH /api/v1/pagamentos/cobrancas/[id] — liga a um negócio a cobrança que nasceu
 * sem nenhum. Só isso: trocar de negócio depois mexeria em ganho já contado.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { cobrancaParaTela, TABELA_DE_COBRANCAS, COLUNAS_DA_COBRANCA, type Cobranca } from "@/lib/pagamentos/cobranca";
import { auditarCobranca, tocarMensagens } from "@/lib/pagamentos/efeitos";
import { ligarVendaAoNegocio } from "@/lib/pagamentos/venda";
import { AO_PAGAR } from "@/lib/pagamentos/vocabulario";

import { abrirCobranca } from "./_abrir";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({ lead_id: z.string().uuid(), ao_pagar: z.enum(AO_PAGAR).default("so_registrar") });

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await abrirCobranca(ctx, "agent");
  if (!p.ok) return p.response;
  const { requestId, admin, organizationId, cobranca, t } = p;
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", t("Pedido inválido."), 400, { requestId });
  try {
    if (!cobrancaParaTela(cobranca).aceita_negocio) return fail("state_conflict", t("Esta cobrança já tem um negócio."), 409, { requestId });
    // Pela sessão: só um negócio que a pessoa enxerga, aberto e do mesmo contato.
    const { data: negocio } = await p.sessao
      .from("crm_leads")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("id", corpo.data.lead_id)
      .eq("contact_id", cobranca.contact_id!)
      .eq("status", "open")
      .maybeSingle();
    if (!negocio) return fail("cobranca_recusada", t("O negócio escolhido não está mais aberto."), 422, { requestId });
    const { data, error } = await admin
      .from(TABELA_DE_COBRANCAS)
      .update({ lead_id: corpo.data.lead_id, ...(cobranca.status === "paga" ? {} : { ao_pagar: corpo.data.ao_pagar }) })
      .eq("organization_id", organizationId)
      .eq("id", cobranca.id)
      .eq("status", cobranca.status)
      .is("lead_id", null)
      .select(COLUNAS_DA_COBRANCA)
      .maybeSingle();
    if (error) throw new Error(`cobrança não ligada (${error.code})`);
    if (!data) return fail("state_conflict", t("Esta cobrança mudou agora. Confira a situação dela."), 409, { requestId });
    const ligada = data as unknown as Cobranca;
    // Já paga: a venda dela passa a contar no negócio, que continua aberto.
    await ligarVendaAoNegocio(admin, ligada);
    await auditarCobranca("pagamento.cobranca_ligada_ao_negocio", ligada, { userId: p.user.id, requestId });
    await tocarMensagens(admin, ligada);
    return ok(cobrancaParaTela(ligada), { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
