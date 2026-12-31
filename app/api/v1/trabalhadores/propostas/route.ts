import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { paginaSchema } from "@/lib/cadencias/paginacao";
import { listarFila } from "@/lib/trabalhadores/propostas/fila";
import { FILTROS_DE_PROPOSTA } from "@/lib/trabalhadores/respostas";

import { abrirPorta, lerFiltros, responderPagina } from "../_porta";

export const dynamic = "force-dynamic";

const filtrosSchema = paginaSchema.extend({ situacao: z.enum(FILTROS_DE_PROPOSTA).default("pendentes") });

export async function GET(req: NextRequest): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const filtros = lerFiltros(porta, req, filtrosSchema);
  if (!filtros.ok) return filtros.response;
  const { situacao, cursor, limit } = filtros.dados;
  return responderPagina(porta, () =>
    listarFila(getRequestPool(), porta.orgId, { userId: porta.autor, role: porta.papel }, { filtro: situacao, cursor, limite: limit }),
  );
}
