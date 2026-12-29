/** A cobrança que quem pede enxerga: a sessão decide o alcance, o servidor lê a linha inteira. */
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import type { ResultadoDoCancelamento } from "@/lib/pagamentos/cancelar";
import { TABELA_DE_COBRANCAS, lerCobranca } from "@/lib/pagamentos/cobranca";
import { createClient } from "@/lib/supabase/server";

import { portaoDosPagamentos } from "../../_portao";

export const FRASE_DO_ENCERRAMENTO: Record<Extract<ResultadoDoCancelamento, { ok: false }>["motivo"], string> = {
  nao_esta_aberta: "Esta cobrança não está mais aberta. Confira a situação dela.",
  sem_conta: "A conta que criou esta cobrança não abre mais. Conecte-a de novo em Receber pagamentos.",
  gateway_fora: "O meio de pagamento não respondeu. A cobrança continua valendo. Tente de novo em alguns minutos.",
  gateway_recusou: "O meio de pagamento não deixou cancelar. A cobrança continua valendo.",
};

export async function abrirCobranca(ctx: { params: Promise<{ id: string }> }, papel: "agent" | "manager") {
  const { id } = await ctx.params;
  const p = await portaoDosPagamentos(papel, true);
  if (!p.ok) return p;
  const { admin, organizationId, requestId, t, user } = p;
  const naoAchada = { ok: false, response: fail("not_found", t("Cobrança não encontrada."), 404, { requestId }) } as const;
  if (!z.string().uuid().safeParse(id).success) return naoAchada;
  try {
    const sessao = await createClient();
    const { data: visivel } = await sessao.from(TABELA_DE_COBRANCAS).select("id").eq("organization_id", organizationId).eq("id", id).maybeSingle();
    const cobranca = visivel ? await lerCobranca(admin, organizationId, id) : null;
    if (!cobranca) return naoAchada;
    const ator = { type: "user", id: user.id, role: p.papel } as const;
    if (cobranca.conversation_id) {
      const fora = await conversaForaDoAlcance(sessao, { organizationId, actor: ator }, cobranca.conversation_id, { requestId, t });
      if (fora) return { ok: false, response: fora } as const;
    }
    return { ...p, sessao, cobranca, ator };
  } catch (e) {
    return { ok: false, response: p.falhou(e) } as const;
  }
}
