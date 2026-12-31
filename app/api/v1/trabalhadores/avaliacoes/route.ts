import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { decodificarCursor } from "@/lib/campanhas/schemas";
import { listarAvaliacoes } from "@/lib/trabalhadores/avaliacao/consulta";

import { abrirPorta, campoInvalido, respostaDoErro } from "../analises/_porta";

export const dynamic = "force-dynamic";

/** O cursor volta de fora e entra no filtro da consulta: só data e uuid passam. */
const posicao = z.object({ created_at: z.iso.datetime({ offset: true }), id: z.uuid() });
const filtros = z.object({ tarefa_id: z.uuid().optional(), cursor: z.string().max(400).optional() });

export async function GET(req: NextRequest): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const lidos = filtros.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!lidos.success) return campoInvalido(porta);
  const cursor = lidos.data.cursor ? posicao.safeParse(decodificarCursor(lidos.data.cursor)) : null;
  if (cursor?.success === false) return campoInvalido(porta);
  try {
    const { data, meta } = await listarAvaliacoes(porta.admin, porta.orgId, { tarefa_id: lidos.data.tarefa_id, cursor: cursor?.data });
    return ok(data, { meta, requestId: porta.requestId });
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}
