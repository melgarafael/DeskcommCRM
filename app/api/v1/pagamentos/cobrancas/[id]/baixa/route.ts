/** POST /api/v1/pagamentos/cobrancas/[id]/baixa — quem gerencia diz que recebeu (`lib/pagamentos/baixa.ts`). */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { darBaixa } from "@/lib/pagamentos/baixa";
import { cobrancaParaTela } from "@/lib/pagamentos/cobranca";
import { MOTIVOS_DE_BAIXA } from "@/lib/pagamentos/vocabulario";

import { FRASE_DO_ENCERRAMENTO, abrirCobranca } from "../_abrir";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({ motivo: z.enum(MOTIVOS_DE_BAIXA) });

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await abrirCobranca(ctx, "manager");
  if (!p.ok) return p.response;
  const { requestId } = p;
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", p.t("Pedido inválido."), 400, { requestId });
  try {
    const r = await darBaixa(p.admin, p.cobranca, corpo.data.motivo, { userId: p.user.id, ator: p.ator, requestId });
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
