import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { importarTrabalhador } from "@/lib/trabalhadores/equipe";
import { trabalhadorExportadoSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, lerCorpo, registrar } from "../../_porta";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, trabalhadorExportadoSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "equipe.importar", corpo: corpo.dados, status: 201 }, async () => {
    const id = await importarTrabalhador(porta.admin, porta.orgId, porta.autor, corpo.dados);
    registrar(porta, "trabalhadores.worker_created", "trabalhadores_equipe", id, { origem: "arquivo" });
    return { id };
  });
}
