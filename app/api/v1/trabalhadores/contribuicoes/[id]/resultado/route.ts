import { NextRequest } from "next/server";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { registrarResultado, resultadoSchema, TETO_DO_RESULTADO } from "@/lib/trabalhadores/contribuidor";

import { abrirPorta, escrever, idDoCaminho, lerCorpo, naoEncontrado, registrar, type ComId } from "../../../_porta";

export const dynamic = "force-dynamic";

/** O que a pessoa trouxe do servidor vira entrega da tarefa. Só administrador, e nada é enviado ao GitHub daqui. */
export async function POST(req: NextRequest, { params }: ComId): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("admin");
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return naoEncontrado(porta);
  const lido = await lerCorpoComTeto(req, TETO_DO_RESULTADO, {
    requestId: porta.requestId,
    acimaDoTeto: porta.t("O envio passa do tamanho máximo aceito."),
  });
  if (!lido.ok) return lido.response;
  const inteiro = new NextRequest(req.url, { method: "POST", body: await lido.corpo.text() });
  const corpo = await lerCorpo(porta, inteiro, resultadoSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "contribuicoes.resultado", corpo: { id, ...corpo.dados }, status: 201 }, async () => {
    const feito = await registrarResultado(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.contribution_registered", "trabalhadores_tarefa", id, feito);
    return feito;
  });
}
