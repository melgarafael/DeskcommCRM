import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { listarConversas } from "@/lib/trabalhadores/analise/consulta";
import { SITUACOES_DA_LEITURA } from "@/lib/trabalhadores/contratos";

import { abrirPorta, campoInvalido, idDoCaminho, naoEncontrado, respostaDoErro } from "../../_porta";

export const dynamic = "force-dynamic";

const filtros = z.object({
  situacao: z.enum(SITUACOES_DA_LEITURA).optional(),
  cursor: z.coerce.number().int().min(1).max(100_000).optional(),
});

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return naoEncontrado(porta);
  const lidos = filtros.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!lidos.success) return campoInvalido(porta);
  try {
    const pagina = await listarConversas(porta.admin, porta.orgId, id, lidos.data);
    return pagina ? ok(pagina.data, { meta: pagina.meta, requestId: porta.requestId }) : naoEncontrado(porta);
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}
