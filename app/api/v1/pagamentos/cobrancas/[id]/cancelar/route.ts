/** POST /api/v1/pagamentos/cobrancas/[id]/cancelar — cancela no gateway e aqui. Se o dinheiro entrou antes, ele vence. */
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { cancelarCobranca } from "@/lib/pagamentos/cancelar";
import { cobrancaParaTela } from "@/lib/pagamentos/cobranca";

import { FRASE_DO_ENCERRAMENTO, abrirCobranca } from "../_abrir";

export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await abrirCobranca(ctx, "agent");
  if (!p.ok) return p.response;
  const { requestId } = p;
  try {
    const r = await cancelarCobranca(p.admin, p.cobranca, { userId: p.user.id, ator: p.ator, requestId });
    if (!r.ok) {
      return fail("cobranca_nao_cancelavel", p.t(FRASE_DO_ENCERRAMENTO[r.motivo]), r.motivo === "gateway_fora" ? 503 : 409, {
        requestId,
        details: { motivo: r.motivo, situacao: r.cobranca.status },
      });
    }
    return ok(cobrancaParaTela(r.cobranca), { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
