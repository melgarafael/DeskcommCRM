/** POST /api/v1/pagamentos/cobrancas/[id]/reenviar — as mesmas mensagens, de novo, em nome de quem clicou. */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { chaveDaRequisicao } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { cobrancaParaTela } from "@/lib/pagamentos/cobranca";
import { FRASES_DE_FALHA } from "@/lib/channels/frases-de-falha";
import { FRASE_DO_IMPEDIMENTO, entregarCobranca, prepararEntrega } from "@/lib/pagamentos/entregar";

import { abrirCobranca } from "../_abrir";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await abrirCobranca(ctx, "agent");
  if (!p.ok) return p.response;
  const { requestId, t, cobranca, user } = p;
  // Sem a chave, um clique repetido por rede lenta mandaria tudo em dobro.
  const chave = chaveDaRequisicao(req);
  if (chave === null || !z.string().uuid().safeParse(chave).success) {
    return fail("validation_failed", t("Pedido inválido."), 400, { requestId, details: { falta: "Idempotency-Key" } });
  }
  try {
    const tela = cobrancaParaTela(cobranca);
    if (!tela.reenviavel) return fail("state_conflict", t("Esta cobrança não está mais aberta. Confira a situação dela."), 409, { requestId });
    const conversa = await prepararEntrega(p.admin, { organizationId: p.organizationId, conversationId: cobranca.conversation_id!, userId: user.id });
    if (!conversa) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
    if (conversa.impedimento) {
      return fail("cobranca_recusada", t(FRASE_DO_IMPEDIMENTO[conversa.impedimento]), 422, { requestId, details: { motivo: conversa.impedimento } });
    }
    const r = await entregarCobranca(p.admin, p.sessao, cobranca, { ator: p.ator, requestId, idioma: user.idioma, reenvio: chave });
    if (!r.enviada && r.incerta) return fail("cobranca_recusada", t(FRASES_DE_FALHA.envio_incerto!), 422, { requestId, details: { resultado_incerto: true } });
    if (!r.enviada) return fail("cobranca_recusada", r.motivo ?? t("A mensagem não saiu. Copie o link e mande ao cliente."), 422, { requestId });
    return ok({ ...tela, enviado_em: cobranca.enviado_em ?? r.enviadoEm }, { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
