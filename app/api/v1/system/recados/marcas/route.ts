/**
 * PATCH /api/v1/system/recados/marcas — marca recados como `visto` ou
 * `dispensado`, em lote: abrir a gaveta marca todos os listados numa chamada
 * (desenho: C12). Só para a frente, e só ids do arquivo atual; o que não se
 * aplicou fica fora de `aplicadas`. Audita `recados.marcado` só quando algo mudou.
 *
 * É REGISTRO do que a tela mostrou: passa com a régua da leitura (`_acesso.ts`).
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { marcarRecados } from "@/lib/recados/acoes";

import { acessoAosRecados, auditarRecados, corpoInvalido, falhaInterna, requestIdDe } from "../_acesso";

export const dynamic = "force-dynamic";

// ponytail: teto folgado — o arquivo tem no máximo 13 recados (3 oportunidades + 10 avisos).
const corpoDasMarcas = z
  .object({ marcas: z.record(z.string().min(1).max(200), z.enum(["visto", "dispensado"])) })
  .strict()
  .refine((c) => {
    const n = Object.keys(c.marcas).length;
    return n >= 1 && n <= 30;
  }, { message: "Informe de 1 a 30 marcas." });

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await acessoAosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  const corpo = corpoDasMarcas.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return corpoInvalido(corpo.error.flatten(), acesso.requestId);

  const resultado = await marcarRecados(corpo.data.marcas, acesso.userId);
  if (!resultado.ok) return falhaInterna("marcas", acesso.requestId);

  if (resultado.mudou) await auditarRecados("recados.marcado", acesso, { marcas: resultado.aplicadas });
  return ok({ mudou: resultado.mudou, aplicadas: resultado.aplicadas }, { requestId: acesso.requestId });
}
