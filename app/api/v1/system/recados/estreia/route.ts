/**
 * POST /api/v1/system/recados/estreia — um fato da estreia do canal (desenho: C5):
 * a faixa de estreia foi desenhada, fechada, a apresentação foi aberta, ou quem
 * administra pediu para ver. Cada fato é gravado uma vez só; `gravou: false` é o
 * repetido, e só a primeira gravação audita `recados.estreia`.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { registrarEventoDaEstreia } from "@/lib/recados/acoes";

import { auditarRecados, corpoInvalido, escritaDosRecados, falhaInterna, requestIdDe } from "../_acesso";

export const dynamic = "force-dynamic";

const corpoDaEstreia = z
  .object({ evento: z.enum(["aviso_exibido", "estreia_fechada", "apresentacao_aberta", "pediu_para_ver"]) })
  .strict();

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await escritaDosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  const corpo = corpoDaEstreia.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return corpoInvalido(corpo.error.flatten(), acesso.requestId);

  const { evento } = corpo.data;
  const resultado = await registrarEventoDaEstreia(evento);
  if (!resultado.ok) return falhaInterna("estreia", acesso.requestId);

  if (resultado.gravou) await auditarRecados("recados.estreia", acesso, { evento });
  return ok({ gravou: resultado.gravou }, { requestId: acesso.requestId });
}
