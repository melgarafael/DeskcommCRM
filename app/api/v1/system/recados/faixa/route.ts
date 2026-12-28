/**
 * POST /api/v1/system/recados/faixa — a tela avisa que DESENHOU a faixa de recado
 * (`exibida`) ou que ela foi fechada/aberta (`encerrada`) (desenho: C5a). Só os
 * ids da faixa que o servidor escolhe agora contam; os outros são ignorados e
 * voltam fora de `ids`. Audita `recados.faixa` só quando alguma linha mudou.
 *
 * É REGISTRO do que a tela mostrou: passa com a régua da leitura (`_acesso.ts`).
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { registrarEventoDaFaixa } from "@/lib/recados/acoes";

import { acessoAosRecados, auditarRecados, corpoInvalido, falhaInterna, requestIdDe } from "../_acesso";

export const dynamic = "force-dynamic";

// ponytail: teto folgado — o arquivo tem no máximo 13 recados (3 oportunidades + 10 avisos).
const corpoDaFaixa = z
  .object({
    evento: z.enum(["exibida", "encerrada"]),
    ids: z.array(z.string().min(1).max(200)).min(1).max(30),
  })
  .strict();

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await acessoAosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  const corpo = corpoDaFaixa.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return corpoInvalido(corpo.error.flatten(), acesso.requestId);

  const { evento, ids } = corpo.data;
  const resultado = await registrarEventoDaFaixa(evento, ids, acesso.userId);
  if (!resultado.ok) return falhaInterna("faixa", acesso.requestId);

  if (resultado.mudou) await auditarRecados("recados.faixa", acesso, { evento, ids: resultado.ids });
  return ok({ mudou: resultado.mudou, ids: resultado.ids }, { requestId: acesso.requestId });
}
