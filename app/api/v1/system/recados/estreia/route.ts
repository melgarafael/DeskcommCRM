/**
 * POST /api/v1/system/recados/estreia — um fato da estreia do canal (desenho: C5):
 * a faixa de estreia foi desenhada, fechada, a apresentação foi aberta, ou quem
 * administra pediu para ver. Cada fato é gravado uma vez só; `gravou: false` é o
 * repetido, e só a primeira gravação audita `recados.estreia`.
 *
 * Os três primeiros são REGISTRO do que a tela mostrou e passam com a régua da
 * leitura. `pediu_para_ver` é ESCOLHA — adianta a primeira busca — e cobra a
 * régua estrita (`_acesso.ts`).
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { registrarEventoDaEstreia } from "@/lib/recados/acoes";
import { EVENTOS_DA_ESTREIA } from "@/lib/recados/estreia";

import { acessoAosRecados, auditarRecados, corpoInvalido, falhaInterna, recusaDaEscolha, requestIdDe } from "../_acesso";

export const dynamic = "force-dynamic";

const corpoDaEstreia = z.object({ evento: z.enum(EVENTOS_DA_ESTREIA) }).strict();

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await acessoAosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  const corpo = corpoDaEstreia.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return corpoInvalido(corpo.error.flatten(), acesso.requestId);

  const { evento } = corpo.data;
  if (evento === "pediu_para_ver") {
    const recusa = await recusaDaEscolha(acesso.requestId);
    if (recusa) return recusa;
  }
  const resultado = await registrarEventoDaEstreia(evento);
  if (!resultado.ok) return falhaInterna("estreia", acesso.requestId);

  if (resultado.gravou) await auditarRecados("recados.estreia", acesso, { evento });
  return ok({ gravou: resultado.gravou }, { requestId: acesso.requestId });
}
