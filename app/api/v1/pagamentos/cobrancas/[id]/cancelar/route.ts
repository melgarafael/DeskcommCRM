/** POST /api/v1/pagamentos/cobrancas/[id]/cancelar — cancela no gateway e aqui. Se o dinheiro entrou antes, ele vence. */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { cancelarCobranca, type ResultadoDoCancelamento } from "@/lib/pagamentos/cancelar";
import { TABELA_DE_COBRANCAS, cobrancaParaTela, lerCobranca } from "@/lib/pagamentos/cobranca";
import { createClient } from "@/lib/supabase/server";

import { portaoDosPagamentos } from "../../../_portao";

export const dynamic = "force-dynamic";

const FRASE: Record<Extract<ResultadoDoCancelamento, { ok: false }>["motivo"], string> = {
  nao_esta_aberta: "Esta cobrança não está mais aberta. Confira a situação dela.",
  sem_conta: "A conta que criou esta cobrança não abre mais. Conecte-a de novo em Receber pagamentos.",
  gateway_fora: "O meio de pagamento não respondeu. A cobrança continua valendo. Tente de novo em alguns minutos.",
  gateway_recusou: "O meio de pagamento não deixou cancelar. A cobrança continua valendo.",
};

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const { id } = await ctx.params;
  const p = await portaoDosPagamentos("agent");
  if (!p.ok) return p.response;
  const { admin, organizationId, requestId, t, user } = p;
  const naoAchada = () => fail("not_found", t("Cobrança não encontrada."), 404, { requestId });
  if (!z.string().uuid().safeParse(id).success) return naoAchada();
  try {
    const sessao = await createClient();
    const { data: visivel } = await sessao.from(TABELA_DE_COBRANCAS).select("id").eq("organization_id", organizationId).eq("id", id).maybeSingle();
    const cobranca = visivel ? await lerCobranca(admin, organizationId, id) : null;
    if (!cobranca) return naoAchada();
    const ator = { type: "user", id: user.id, role: p.papel } as const;
    if (cobranca.conversation_id) {
      const fora = await conversaForaDoAlcance(sessao, { organizationId, actor: ator }, cobranca.conversation_id, { requestId, t });
      if (fora) return fora;
    }
    const r = await cancelarCobranca(admin, cobranca, { userId: user.id, ator, requestId });
    if (!r.ok) {
      return fail("cobranca_nao_cancelavel", t(FRASE[r.motivo]), r.motivo === "gateway_fora" ? 503 : 409, {
        requestId,
        details: { motivo: r.motivo, situacao: r.cobranca.status },
      });
    }
    return ok(cobrancaParaTela(r.cobranca), { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
