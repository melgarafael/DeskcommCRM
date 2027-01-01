import type { NextRequest } from "next/server";
import { z } from "zod";

import { chaveDaRequisicao, comIdempotencia } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { agirNoAchado } from "@/lib/trabalhadores/analise/acoes";
import { acaoDoAchadoSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, campoInvalido, idDoCaminho, naoEncontrado, respostaDoErro } from "../../../analises/_porta";

export const dynamic = "force-dynamic";

const ACAO_NA_AUDITORIA: string = "trabalhadores.finding_changed";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const { requestId, orgId, userId, admin, t } = porta;
  const id = await idDoCaminho(params);
  if (!id) return naoEncontrado(porta);
  const corpo = acaoDoAchadoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return campoInvalido(porta);
  const chave = chaveDaRequisicao(req);
  if (chave && !z.uuid().safeParse(chave).success) {
    return fail("validation_error", "Idempotency-Key deve ser UUID", 400, { requestId });
  }

  const agir = async () => {
    const mudou = await agirNoAchado({ admin, orgId, autor: userId, requestId }, id, corpo.data);
    if (mudou) {
      void audit({
        action: ACAO_NA_AUDITORIA as AuditAction, actorUserId: userId, organizationId: orgId, resourceType: "trabalhadores_achado",
        resourceId: id, requestId, metadata: { acao: corpo.data.acao, situacao: mudou.situacao, tarefa_id: mudou.tarefa_id ?? mudou.tarefa_da_equipe_id ?? null },
      });
    }
    return mudou;
  };
  try {
    if (!chave) {
      const mudou = await agir();
      return mudou ? ok(mudou, { requestId }) : naoEncontrado(porta);
    }
    const desfecho = await comIdempotencia({
      organizationId: orgId, endpoint: "trabalhadores.achados.acoes", chave, corpo: { autor: userId, id, ...corpo.data },
      executar: async () => ({ resposta: await agir(), status: 200 }),
    });
    if (desfecho.tipo === "conflito") {
      return fail("idempotency_conflict", t("Esta chave já foi usada com outro pedido."), 409, { requestId });
    }
    if (desfecho.tipo === "em_curso") {
      return fail("idempotency_in_progress", t("O primeiro envio ainda está em andamento."), 409, { requestId });
    }
    return desfecho.resposta ? ok(desfecho.resposta, { requestId }) : naoEncontrado(porta);
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}
